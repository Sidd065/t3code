/**
 * Shows every conversation that Claude Code and Codex had on this machine as a thread, also one
 * from a terminal, and follows it while it goes on there. T3 Code's scanner reads the files. What
 * T3 Code runs itself stays with the thread that runs it, and a deleted thread stays deleted.
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as agentcTakeover from "./agentcTakeover.ts";
import type { AgentcThread } from "./agentcThreads.ts";
import { spokenMessages } from "./conversationText.ts";
import * as conversationWriter from "./conversationWriter.ts";
import * as oldThreadModel from "./oldThreadModel.ts";
import * as threadPlaces from "./threadPlaces.ts";
import {
  type HistoryDriver,
  isByPerson,
  listTranscripts,
  type TranscriptFile,
  whenClaudeWrote,
} from "./transcriptFiles.ts";

const LOOK_EVERY = "1 minute";
/** An agent at work writes all the time. Its file is read in a pause, or this long after the last time. */
const PAUSE_MS = 30_000;
const LONGEST_WAIT_MS = 10 * 60_000;
/** How much of a conversation a thread takes over. The second try is for one that is too big. */
const MESSAGES = [10_000, 200] as const;
/** T3 Code's scanner reads at most 100 files and 4 GB at once. */
const FILES_AT_ONCE = 25;
const BYTES_AT_ONCE = 2 * 1024 ** 3;
const DRIVERS: ReadonlyArray<HistoryDriver> = ["claudeAgent", "codex"];

interface Found extends TranscriptFile {
  /** The first account that uses the folder of the file. */
  readonly account: ProviderInstanceId;
}

interface Look {
  /** The file as it was then. */
  readonly stamp: string;
  readonly at: number;
  /** How often it could not be read like that. */
  readonly failures: number;
}

type Known = ReadonlyMap<string, AgentcThread>;
type Outcome = Extract<
  AgentSessionScanner.AgentSessionRecentThread,
  { readonly _tag: "Importable" }
>;

const stampOf = (file: {
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number | null;
}) => `${file.size}:${file.mtimeMs}:${file.filePath}`;

const threadIdOf = (driver: string, nativeId: string) =>
  ThreadId.make(`import:${driver}:${nativeId}`);

/** Before its first check, an account has neither models nor limits. */
const isChecked = ({ enabled, installed, status }: ServerProvider) =>
  !enabled || installed || status !== "warning";

function* inBatches(files: ReadonlyArray<Found>) {
  let batch: Array<Found> = [];
  let bytes = 0;
  for (const file of files) {
    if (batch.length === FILES_AT_ONCE || (batch.length > 0 && bytes + file.size > BYTES_AT_ONCE)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += file.size;
  }
  if (batch.length > 0) yield batch;
}

export const make = Effect.gen(function* () {
  // A staged server must accept account settings before assigning any old conversations.
  // Read once so the periodic scan cannot race the restart that loads the new accounts.
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (yield* fs.exists(path.join(baseDir, "hold-history")).pipe(Effect.orDie)) {
    yield* Effect.logInfo("fork.history-paused");
    return { begin: Effect.void, look: () => Effect.void };
  }
  const { recentThreads, history } = yield* AgentSessionScanner.AgentSessionScanner;
  if (history === undefined)
    return yield* Effect.die("This scanner cannot read old conversations.");
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const writer = yield* conversationWriter.make;
  const places = yield* threadPlaces.make;
  const pickModel = yield* oldThreadModel.make;
  const agentc = yield* agentcTakeover.make({ history, writer, places, pickModel, threadIdOf });

  const looks = new Map<string, Look>();
  const lookAtSame = (file: Found): Look | undefined => {
    const last = looks.get(file.nativeId);
    return last?.stamp === stampOf(file) ? last : undefined;
  };

  const isDue = (file: Found, now: number, known: Known) => {
    const same = lookAtSame(file);
    if (same !== undefined) return same.failures > 0 && same.failures < MESSAGES.length;
    if (known.has(file.nativeId)) return true;
    const last = looks.get(file.nativeId);
    if (last === undefined) looks.set(file.nativeId, { stamp: "", at: now, failures: 0 });
    return now - file.mtimeMs >= PAUSE_MS || now - (last?.at ?? now) >= LONGEST_WAIT_MS;
  };

  /** The native conversations that a thread of T3 Code's own has. */
  const nativeElsewhere = Effect.gen(function* () {
    const nativeId = sql.literal(
      "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId') END",
    );
    const rows = yield* sql<{
      readonly driver: string;
      readonly native_id: string;
      readonly thread_id: string;
    }>`
      SELECT driver, thread_id, ${nativeId} AS native_id
      FROM orchestration_v2_projection_provider_threads
      WHERE driver IN ${sql.in(DRIVERS)} AND (${nativeId}) IS NOT NULL
    `.pipe(NodeSqliteClient.readOnly);
    return new Set(
      rows.flatMap((row) =>
        row.thread_id === threadIdOf(row.driver, row.native_id) ? [] : [row.native_id],
      ),
    );
  });

  const show = Effect.fn("ForkHistory.show")(function* (
    file: Found,
    folder: string,
    root: string,
    { thread, source, worktree }: Outcome,
    old: AgentcThread | undefined,
  ) {
    const driver = ProviderDriverKind.make(file.driver);
    const project = yield* places.projectAt(root);
    const { omittedMessageCount: missing } = thread;
    const conversation: conversationWriter.Conversation = {
      threadId: threadIdOf(file.driver, file.nativeId),
      projectId: project.id,
      driver,
      nativeId: file.nativeId,
      source,
      selection: yield* pickModel({
        driver,
        account: file.account,
        models: [old?.model ?? null, thread.model],
        effort: old?.effort ?? null,
      }),
      folder,
      worktreePath: folder === project.workspaceRoot ? null : folder,
      branch: worktree?.branch ?? null,
      title: thread.title,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      messages: spokenMessages(file.driver, thread.messages),
      notice:
        missing === 0
          ? null
          : `${missing} earlier ${missing === 1 ? "message is" : "messages are"} not shown here. The agent still has the whole conversation.`,
    };
    if (old === undefined) return yield* writer.write(conversation);
    const rewoundTo =
      old.resumeAt === null ? null : yield* whenClaudeWrote(file.filePath, old.resumeAt);
    yield* writer.write(agentcTakeover.withAgentc(conversation, old, rewoundTo));
  });

  const read = Effect.fn("ForkHistory.read")(function* (
    root: string,
    files: ReadonlyArray<Found>,
    folders: ReadonlyMap<string, string>,
    known: Known,
  ) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const left = new Map(files.map((file) => [file.filePath, file]));
    const depths = new Map(
      files.map((file) => [file.filePath, MESSAGES[lookAtSame(file)?.failures ?? 0]!]),
    );
    yield* recentThreads(root, [], (filePath) => depths.get(filePath) ?? 0).pipe(
      Stream.runForEach(
        Effect.fnUntraced(
          function* (outcome) {
            if (outcome._tag !== "Importable") return;
            const file = left.get(outcome.source.filePath);
            const folder = folders.get(outcome.source.filePath);
            if (file === undefined || folder === undefined) return;
            yield* show(file, folder, root, outcome, known.get(file.nativeId));
            left.delete(file.filePath);
            looks.set(file.nativeId, { stamp: stampOf(outcome.source), at: now, failures: 0 });
          },
          // One conversation that cannot be shown keeps no other one away.
          Effect.catchCause((cause) => Effect.logWarning("fork.history-not-shown", { cause })),
        ),
      ),
    );
    for (const file of left.values()) {
      const failures = (lookAtSame(file)?.failures ?? 0) + 1;
      looks.set(file.nativeId, { stamp: stampOf(file), at: now, failures });
    }
  });

  /** Shows what is new since the last look. */
  const look = Effect.fn("ForkHistory.look")(function* (known: Known = new Map()) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const homes = yield* history.homes;
    const found = new Map<string, Found>();
    for (const driver of DRIVERS) {
      for (const { homePath, providerInstanceId } of homes.get(driver) ?? []) {
        for (const file of yield* listTranscripts(driver, homePath)) {
          if ((found.get(file.nativeId)?.mtimeMs ?? 0) > file.mtimeMs) continue;
          found.set(file.nativeId, { ...file, account: providerInstanceId });
        }
      }
    }
    const due = [...found.values()].filter((file) => isDue(file, now, known));
    if (due.length === 0) return;

    const leave = (file: Found) =>
      looks.set(file.nativeId, { stamp: stampOf(file), at: now, failures: 0 });
    const elsewhere = yield* nativeElsewhere;
    const wanted: Array<Found> = [];
    for (const file of due) {
      const isWanted =
        !elsewhere.has(file.nativeId) &&
        (yield* writer.accepts(threadIdOf(file.driver, file.nativeId))) &&
        (known.has(file.nativeId) ||
          (yield* isByPerson(file).pipe(Effect.orElseSucceed(() => false))));
      if (isWanted) wanted.push(file);
      else leave(file);
    }
    if (wanted.length === 0) return;

    const folders = yield* history.foldersOf(new Set(wanted.map(({ filePath }) => filePath)));
    const roots = yield* history.rootsOf([...new Set(folders.values())]);
    const rootOf = ({ filePath }: Found) => roots.get(folders.get(filePath) ?? "")?.path;
    // Nobody can go on in a folder that is gone.
    for (const file of wanted) if (rootOf(file) === undefined) leave(file);
    const byRoot = [...Map.groupBy(wanted, rootOf)].flatMap(([root, files]) =>
      root === undefined ? [] : [{ root, files }],
    );
    // A folder comes before what is inside it, and its project takes that in.
    for (const { root, files } of byRoot.sort((a, b) => (a.root < b.root ? -1 : 1))) {
      for (const batch of inBatches(files)) yield* read(root, batch, folders, known);
    }
  });

  /** Comes before the first look, because agentc knows more of a conversation than its file says. */
  const begin = Effect.gen(function* () {
    for (const { runtimePayload } of yield* runtimes.list()) {
      const sources = Option.getOrUndefined(
        AgentSessionScanner.decodeImportedTranscriptPayload(runtimePayload),
      )?.importedTranscripts;
      for (const source of sources ?? []) {
        looks.set(source.providerSessionId, { stamp: stampOf(source), at: 0, failures: 0 });
      }
    }
    yield* registry.getProviders.pipe(
      Effect.repeat({
        until: (providers) => providers.every(isChecked),
        schedule: Schedule.spaced("2 seconds"),
        times: 30,
      }),
    );
    yield* agentc.takeOver(look);
  }).pipe(Effect.withSpan("ForkHistory.begin"));

  return { begin, look };
});

/** Whether it succeeded. */
const attempt = <A, E, R>(step: Effect.Effect<A, E, R>) =>
  step.pipe(
    Effect.as(true),
    Effect.catchCause((cause) =>
      Effect.as(Effect.logWarning("fork.history-look-failed", { cause }), false),
    ),
  );

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { begin, look } = yield* make;
    const schedule = Schedule.spaced(LOOK_EVERY);
    yield* forkParked(
      attempt(begin).pipe(
        Effect.repeat({ until: (isDone) => isDone, times: 5, schedule }),
        Effect.andThen(Effect.repeat(attempt(look()), schedule)),
      ),
    );
  }),
);
