/**
 * Takes over the threads of agentc, once, when it is on this machine and does not run any more. The
 * agents' own files give the conversations, and agentc adds what only it knows: names, notes,
 * unsent messages, side questions, and what was said before the present agent joined. A thread
 * whose agent cannot go on with its own memory gets agentc's text to read.
 */
import * as NodeNet from "node:net";
import { IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as agentcThreads from "./agentcThreads.ts";
import type { AgentcThread } from "./agentcThreads.ts";
import { spokenMessages } from "./conversationText.ts";
import type * as conversationWriter from "./conversationWriter.ts";
import * as ForkDocument from "./ForkDocument.ts";
import * as ForkTexts from "./ForkTexts.ts";
import type { PickOldThreadModel } from "./oldThreadModel.ts";
import type { ThreadPlaces } from "./threadPlaces.ts";
import { listCodexParts } from "./transcriptFiles.ts";

/** The clocks of agentc's list and of the agent's file differ by the time a message took to start. */
const SAME_TIME_MS = 60_000;
/** Its service is killed when it needs longer than that to stop. */
const SAVES_WITHIN = "1 minute";

const TakenOver = Schema.Struct({
  at: Schema.NullOr(IsoDateTime),
  /** Threads that could not be taken over. */
  failed: Schema.Array(Schema.String),
});
type TakenOver = typeof TakenOver.Type;
const decodeTakenOver = Schema.decodeUnknownEffect(Schema.fromJsonString(TakenOver));
const encodeTakenOver = Schema.encodeEffect(Schema.fromJsonString(TakenOver));

const inOrder = (messages: ReadonlyArray<ImportedHistoryMessage>) =>
  [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

const stateOf = ({ updatedAt, named, pinned, settled, archived }: AgentcThread) => {
  const at = DateTime.makeUnsafe(updatedAt);
  return {
    ...(named ? { titleRenamed: true } : {}),
    ...(pinned ? { pinnedAt: at } : {}),
    ...(settled ? { settledOverride: "settled" as const, settledAt: at } : {}),
    ...(archived ? { archivedAt: at } : {}),
  };
};

const spokenIn = ({ driver, messages }: AgentcThread) =>
  spokenMessages(driver === "codex" ? "codex" : "claudeAgent", messages);

/** The two write the same message with other spaces and line ends. */
const wordsOf = (text: string) => text.trim().replace(/\s+/g, " ");

const lastRequest = (messages: ReadonlyArray<ImportedHistoryMessage>) =>
  wordsOf(messages.findLast(({ role }) => role === "user")?.text ?? "");

/** The agent's own conversation with what only agentc has of it. */
export function withAgentc(
  conversation: conversationWriter.Conversation,
  old: AgentcThread,
  /** When the entry was written that the owner went back to. */
  rewoundTo: string | null,
): conversationWriter.Conversation {
  const theirs = spokenIn(old);
  // Claude's file keeps what was taken back at its end until something else follows.
  const isRewound =
    rewoundTo !== null && lastRequest(conversation.messages) !== lastRequest(theirs);
  const own = isRewound
    ? conversation.messages.filter(
        ({ createdAt }) => Date.parse(createdAt) <= Date.parse(rewoundTo),
      )
    : conversation.messages;
  const start = Date.parse(own[0]?.createdAt ?? conversation.createdAt) - SAME_TIME_MS;
  const said = new Set(own.map(({ role, text }) => `${role}:${wordsOf(text)}`));
  const asked = own.flatMap(({ role, text }) => (role === "user" ? [wordsOf(text)] : []));
  const others = theirs.filter(({ role, text, createdAt }) => {
    const words = wordsOf(text);
    if (said.has(`${role}:${words}`)) return false;
    if (Date.parse(createdAt) < start) return true;
    // One that never got through, or that came from another Claude session.
    return role === "user" && !asked.some((longer) => longer.includes(words));
  });
  return {
    ...conversation,
    title: old.named ? old.title : conversation.title,
    createdAt:
      Date.parse(old.createdAt) < Date.parse(conversation.createdAt)
        ? old.createdAt
        : conversation.createdAt,
    messages: inOrder([...others, ...own, ...old.sideQuestions]),
    resumeAt: isRewound ? old.resumeAt : null,
    known: stateOf(old),
  };
}

const answers = (socketPath: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = NodeNet.connect(socketPath);
    socket.once("connect", () => resume(Effect.succeed(true)));
    socket.once("error", () => resume(Effect.succeed(false)));
    return Effect.sync(() => socket.destroy());
  });

export const make = Effect.fn("agentcTakeover.make")(function* (tools: {
  readonly history: NonNullable<AgentSessionScanner.AgentSessionScanner["Service"]["history"]>;
  readonly writer: Effect.Success<typeof conversationWriter.make>;
  readonly places: ThreadPlaces;
  readonly pickModel: PickOldThreadModel;
  readonly threadIdOf: (driver: string, nativeId: string) => ThreadId;
}) {
  const { history, writer, places, pickModel, threadIdOf } = tools;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const texts = yield* ForkTexts.ForkTexts;
  const taken = yield* ForkDocument.open<TakenOver>({
    key: "agentc",
    empty: { at: null, failed: [] },
    decode: decodeTakenOver,
    encode: encodeTakenOver,
  });
  const stateDir = path.join(env.XDG_STATE_HOME ?? path.join(homeDir, ".local", "state"), "agentc");
  const runtimeDir = env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`;
  const socketPath = path.join(runtimeDir, "agentc", "agentc.sock");

  /** Codex only opens what lies in its own folder. */
  const copyForCodex = Effect.fnUntraced(function* (threads: ReadonlyArray<AgentcThread>) {
    const home = (yield* history.homes).get("codex")?.[0]?.homePath;
    if (home === undefined) return;
    const ids = new Set(
      threads.flatMap(({ driver, nativeId }) =>
        driver === "codex" && nativeId !== null ? [nativeId] : [],
      ),
    );
    const from = path.join(stateDir, "codex-home");
    for (const { isOwn, filePath, mtimeMs } of yield* listCodexParts(from, ids)) {
      // Codex also looks for the original of a fork in its archive, where it is no thread.
      const name = isOwn
        ? path.relative(from, filePath)
        : path.join("archived_sessions", path.basename(filePath));
      const to = path.join(home, name);
      if (yield* fs.exists(to)) continue;
      yield* fs.makeDirectory(path.dirname(to), { recursive: true });
      // A server that stops in the middle must not leave half a conversation under the right name.
      yield* fs.copyFile(filePath, `${to}.part`);
      yield* fs.utimes(`${to}.part`, mtimeMs / 1000, mtimeMs / 1000);
      yield* fs.rename(`${to}.part`, to);
    }
  });

  /** Writes a thread whose agent has nothing of its own that it could go on with here. */
  const writeText = Effect.fnUntraced(function* (thread: AgentcThread, threadId: ThreadId) {
    const { folder } = thread;
    const root = (yield* history.rootsOf([folder])).get(folder)?.path;
    const project = yield* root === undefined
      ? places.projectAround(folder)
      : places.projectAt(root);
    const isGone = root === undefined;
    const driver = ProviderDriverKind.make(thread.driver);
    const model = thread.model;
    yield* writer.write({
      threadId,
      projectId: project.id,
      driver,
      nativeId: null,
      source: null,
      selection: yield* pickModel({
        driver,
        account: null,
        // Pi names a model of OpenRouter after it, and one of an own server as agentc did.
        models: driver === "pi" && model !== null ? [model, `openrouter/${model}`] : [model],
        effort: thread.effort,
      }),
      folder: isGone ? project.workspaceRoot : folder,
      worktreePath: isGone || folder === project.workspaceRoot ? null : folder,
      branch: isGone ? null : thread.branch,
      title: thread.title,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      messages: inOrder([...spokenIn(thread), ...thread.sideQuestions]),
      notice: isGone
        ? `The folder of this conversation is gone: ${folder}. It continues in ${project.workspaceRoot}.`
        : null,
      known: stateOf(thread),
    });
  });

  const finish = Effect.fnUntraced(function* (thread: AgentcThread) {
    const { id, driver, nativeId, note, unsent, messages } = thread;
    const threadId = nativeId === null ? threadIdOf("agentc", id) : threadIdOf(driver, nativeId);
    if ((yield* projections.findThread(threadId)) === null) {
      if (messages.length === 0 && note === "" && unsent === "") return;
      yield* writeText(thread, threadId);
    }
    if (note !== "") yield* texts.write({ threadId, kind: "note", text: note, over: null });
    if (unsent !== "") yield* texts.write({ threadId, kind: "unsent", text: unsent, over: null });
  });

  const takeOver = Effect.fn("agentcTakeover.takeOver")(function* <E, R>(
    look: (known: ReadonlyMap<string, AgentcThread>) => Effect.Effect<void, E, R>,
  ) {
    if ((yield* taken.get).at !== null) return;
    if ((yield* agentcThreads.listThreadFiles(stateDir)).length === 0) return;
    while (yield* answers(socketPath)) {
      yield* Effect.logInfo("fork.agentc-still-runs");
      yield* answers(socketPath).pipe(
        Effect.repeat({ while: (runs) => runs, schedule: Schedule.spaced("30 seconds") }),
      );
      // It closes its socket first and saves its threads afterwards. A restarted one is back by then.
      yield* Effect.sleep(SAVES_WITHIN);
    }
    const files = yield* agentcThreads.listThreadFiles(stateDir);
    const failed: Array<string> = [];
    const attempt = <A, E2, R2>(what: string, step: Effect.Effect<A, E2, R2>) =>
      step.pipe(
        Effect.asSome,
        Effect.catchCause((cause) => {
          failed.push(what);
          return Effect.logWarning("fork.agentc-not-taken-over", { what, cause }).pipe(
            Effect.as(Option.none<A>()),
          );
        }),
      );

    const projects = yield* attempt("projects.json", agentcThreads.readProjects(stateDir));
    for (const folder of Option.getOrElse(projects, () => [])) {
      yield* attempt(folder, places.projectAt(folder));
    }
    const threads: Array<AgentcThread> = [];
    for (const file of files) {
      const thread = yield* attempt(path.basename(file), agentcThreads.readThread(file));
      if (Option.isSome(thread) && thread.value !== null) threads.push(thread.value);
    }
    yield* attempt("codex-home", copyForCodex(threads));
    const known = new Map(
      threads.flatMap((thread) => (thread.nativeId === null ? [] : [[thread.nativeId, thread]])),
    );
    // The second look is for what the first one could not read whole.
    yield* attempt("transcripts", Effect.andThen(look(known), look(known)));
    for (const thread of threads) yield* attempt(thread.id, finish(thread));
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* taken.modify(() => ({ at, failed }));
    yield* Effect.logInfo("fork.agentc-taken-over", { threads: threads.length, failed });
  });

  return { takeOver };
});
