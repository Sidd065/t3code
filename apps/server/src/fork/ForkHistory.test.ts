import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkFollowUp from "./ForkFollowUp.ts";
import * as ForkHistory from "./ForkHistory.ts";
import * as ForkRuntime from "./ForkRuntime.ts";
import * as ForkTexts from "./ForkTexts.ts";
import * as HistorySources from "./historySources.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const CHAT = "0b7c52c6-2f6e-4f43-9a57-6b1c5a1f6b01";
const minutesAgo = (minutes: number) => NOW - minutes * 60_000;

const FORK = "01a2853e-0000-7000-8000-000000000002";
const FORK_REWOUND = "01a2853e-0000-7000-8000-000000000003";
const ORIGINAL = "01a2853e-0000-7000-8000-000000000004";
const FROM_ELSEWHERE = "01a2853e-0000-7000-8000-000000000005";

interface Said {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly at: number;
}

const transcript = (cwd: string, said: ReadonlyArray<Said>) =>
  said
    .map(({ role, text, at }) =>
      JSON.stringify({
        type: role,
        cwd,
        sessionId: CHAT,
        entrypoint: "cli",
        timestamp: DateTime.formatIso(DateTime.makeUnsafe(at)),
        message: { role, content: [{ type: "text", text }] },
      }),
    )
    .join("\n");

/** What Codex writes. `base` is the file it builds on, with its id. */
const rollout = (
  id: string,
  cwd: string,
  texts: ReadonlyArray<string>,
  options: {
    readonly provider?: string;
    readonly base?: { readonly id: string; readonly file: string };
  } = {},
) =>
  [
    {
      type: "session_meta",
      payload: {
        id,
        cwd,
        originator: "agentc",
        source: "vscode",
        model_provider: options.provider ?? "openai",
        history_mode: "paginated",
        ...(options.base && {
          history_base: {
            thread_id: options.base.id,
            end_byte_offset: Buffer.byteLength(options.base.file),
          },
        }),
      },
    },
    ...texts.map((message) => ({ type: "event_msg", payload: { type: "user_message", message } })),
  ]
    .map((record) => `${JSON.stringify(record)}\n`)
    .join("");

/** A machine with a home folder of its own, on which the server can start more than once. */
const machine = Effect.gen(function* () {
  yield* TestClock.setTime(NOW);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fork-history-" }));
  const folder = path.join(home, "work");
  yield* fs.makeDirectory(folder);

  const save = Effect.fnUntraced(function* (name: string, contents: string, at: number) {
    const file = path.join(home, name);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, contents);
    yield* fs.utimes(file, at / 1000, at / 1000);
  });

  const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerServer = ProviderReplayHarness.layerWithRegistry(
    { name: "fork-history" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
  );
  const layerProjects = ProjectService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        LegacyV1ThreadImporter.layer,
        ProjectEnrichmentService.layer.pipe(
          Layer.provide(
            Layer.merge(
              RepositoryIdentityResolver.layer,
              ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer)),
            ),
          ),
        ),
      ),
    ),
    Layer.provide(WorkspacePaths.layer),
  );
  const layerStores = Layer.mergeAll(
    ServerConfig.layerTest(folder, path.join(home, "t3")),
    ServerSettings.layerTest(),
    ProjectStore.layer,
    ProviderSessionRuntime.layer,
    IdAllocator.layer,
    ForkDatabase.layerMemory,
  );
  const server = yield* Layer.build(
    layerProjects.pipe(
      Layer.provideMerge(Layer.merge(layerServer, layerStores)),
      Layer.provideMerge(Layer.merge(SqlitePersistence.layerMemory, layerPlatform)),
    ),
  );
  const projections = Context.get(server, ProjectionStore.ProjectionStoreV2);

  const start = Effect.gen(function* () {
    const services = yield* Layer.build(
      ForkRuntime.layerServices.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            ProviderRegistry.layerEmpty,
            ProviderInstanceRegistry.layerEmpty,
            ForkFollowUp.layer,
            AgentSessionScanner.layer.pipe(Layer.provide(HistorySources.layer)),
          ),
        ),
      ),
    );
    const history = yield* ForkHistory.make.pipe(Effect.provideContext(services));
    yield* history.begin;
    yield* history.look();
    return { look: history.look(), texts: Context.get(services, ForkTexts.ForkTexts) };
  }).pipe(
    Effect.provideContext(server),
    Effect.provideService(HostProcess.HomeDirectory, home),
    // An agentc that runs on the developer's machine would be waited for.
    Effect.provideService(HostProcess.Environment, { XDG_RUNTIME_DIR: home }),
  );

  return {
    folder,
    save,
    start,
    projections,
    orchestrator: Context.get(server, Orchestrator.OrchestratorV2),
    messagesOf: (threadId: ThreadId) =>
      projections
        .getThreadRecords(threadId, ["messages"])
        .pipe(Effect.map(({ messages }) => messages.map(({ role, text }) => `${role}: ${text}`))),
  };
});

const layerFiles = NodeServices.layer;

it.effect("shows a conversation from a terminal, follows it there, and forgets a deleted one", () =>
  Effect.gen(function* () {
    const { folder, save, start, projections, orchestrator, messagesOf } = yield* machine;
    const file = `.claude/projects/work/${CHAT}.jsonl`;
    const threadId = ThreadId.make(`import:claudeAgent:${CHAT}`);
    const first: ReadonlyArray<Said> = [
      { role: "user", text: "Fix the build", at: minutesAgo(30) },
      { role: "assistant", text: "Fixed.", at: minutesAgo(29) },
    ];
    yield* save(file, transcript(folder, first), minutesAgo(29));
    const server = yield* start;
    expect(yield* messagesOf(threadId)).toEqual(["user: Fix the build", "assistant: Fixed."]);

    // The same words once more, and in the same moment as the answer before.
    const more: ReadonlyArray<Said> = [
      ...first,
      { role: "user", text: "Fix the build", at: minutesAgo(29) },
      { role: "assistant", text: "Fixed.", at: minutesAgo(28) },
    ];
    yield* save(file, transcript(folder, more), minutesAgo(28));
    yield* server.look;
    yield* server.look;
    const all = ["user: Fix the build", "assistant: Fixed."];
    expect(yield* messagesOf(threadId)).toEqual([...all, ...all]);

    yield* start;
    expect(yield* messagesOf(threadId)).toEqual([...all, ...all]);

    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete"),
      threadId,
    });
    yield* save(
      file,
      transcript(folder, [...more, { role: "user", text: "Go on", at: minutesAgo(27) }]),
      minutesAgo(27),
    );
    const { look } = yield* start;
    yield* look;
    expect((yield* projections.findThread(threadId))?.deletedAt).not.toBeNull();
    expect((yield* projections.listActiveShellIndex()).length).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(layerFiles)),
);

it.effect("takes over what only agentc knew, once", () =>
  Effect.gen(function* () {
    const { folder, save, start, projections, messagesOf } = yield* machine;
    const saved = (id: string, meta: object, items: ReadonlyArray<object>) =>
      save(
        `.local/state/agentc/sessions/${id}.json`,
        JSON.stringify({ meta: { id, cwd: folder, ...meta }, seq: 1, items }),
        minutesAgo(20),
      );
    yield* save(
      `.claude/projects/work/${CHAT}.jsonl`,
      transcript(folder, [
        { role: "user", text: "Go on with the build", at: minutesAgo(30) },
        { role: "assistant", text: "Fixed.", at: minutesAgo(29) },
      ]),
      minutesAgo(29),
    );
    yield* saved(
      CHAT,
      {
        agent: "claude",
        title: "The build",
        note: "Ask about the tests",
        createdAt: minutesAgo(90),
        updatedAt: minutesAgo(25),
        asides: [{ question: "How long?", answer: "An hour.", ts: minutesAgo(26) }],
        queue: [{ blocks: [{ type: "text", text: "And then deploy" }] }],
      },
      [
        { kind: "user", ts: minutesAgo(90), text: "Fix the build" },
        { kind: "tool", ts: minutesAgo(89), payload: { deep: [{ output: "…" }] } },
        { kind: "agent", ts: minutesAgo(88), text: "I found the reason." },
        { kind: "user", ts: minutesAgo(30), text: "Go on with the build" },
        { kind: "agent", ts: minutesAgo(29), text: "Fixed." },
      ],
    );
    const other = "01a2853e-0000-7000-8000-000000000001";
    yield* saved(
      other,
      {
        agent: "codex",
        wantModel: "vendor/some-model",
        title: "Another provider",
        createdAt: minutesAgo(60),
        updatedAt: minutesAgo(55),
      },
      [
        { kind: "user", ts: minutesAgo(60), text: "Are you there?", state: "failed" },
        { kind: "user", ts: minutesAgo(58), text: "Are you there?" },
        { kind: "agent", ts: minutesAgo(57), text: "Yes." },
        { kind: "user", ts: minutesAgo(56), text: "Hello from Sam", from: "Sam" },
      ],
    );

    const { texts } = yield* start;
    const threadId = ThreadId.make(`import:claudeAgent:${CHAT}`);
    const otherId = ThreadId.make(`import:agentc:${other}`);
    const conversation = [
      "user: Fix the build",
      "assistant: I found the reason.",
      "user: Go on with the build",
      "assistant: Fixed.",
      "user: Side question: How long?",
      "assistant: An hour.",
    ];
    expect(yield* messagesOf(threadId)).toEqual(conversation);
    expect(yield* messagesOf(otherId)).toEqual([
      "user: Are you there?",
      "assistant: Yes.",
      "user: From Sam, through a share link:\n\nHello from Sam",
    ]);
    expect(yield* projections.findThread(threadId)).toMatchObject({ title: "The build" });
    expect(yield* projections.findThread(otherId)).toMatchObject({ providerInstanceId: "pi" });
    const known = yield* texts.changes(null).pipe(Stream.take(1), Stream.runCollect);
    expect([...known].flat().map(({ kind, text }) => `${kind}: ${text}`)).toEqual([
      "note: Ask about the tests",
      "unsent: And then deploy",
    ]);

    // agentc's files stay where they are, and what the owner changes from now on counts.
    const note = [...known].flat().find(({ kind }) => kind === "note")!;
    yield* texts.write({ threadId, kind: "note", text: "", over: note.at });
    const again = yield* start;
    expect(yield* messagesOf(threadId)).toEqual(conversation);
    const left = yield* again.texts.changes(null).pipe(Stream.take(1), Stream.runCollect);
    expect([...left].flat().map(({ kind }) => kind)).toEqual(["unsent"]);
  }).pipe(Effect.scoped, Effect.provide(layerFiles)),
);

it.effect("takes over a fork of Codex with every file it builds on", () =>
  Effect.gen(function* () {
    const { folder, save, start, projections, messagesOf } = yield* machine;
    const original = rollout(ORIGINAL, folder, ["Look around"]);
    const fork = rollout(FORK, folder, ["Build it"], { base: { id: ORIGINAL, file: original } });
    const files = {
      [ORIGINAL]: original,
      [FORK]: fork,
      [`${FORK}_${FORK_REWOUND}`]: rollout(FORK, folder, ["Build it better"], {
        base: {
          id: FORK,
          file: rollout(FORK, folder, [], { base: { id: ORIGINAL, file: original } }),
        },
      }),
      [FROM_ELSEWHERE]: rollout(FROM_ELSEWHERE, folder, ["Hello"], { provider: "somebody" }),
    };
    for (const [index, [name, contents]] of Object.entries(files).entries()) {
      const at = minutesAgo(50 - index);
      yield* save(
        `.local/state/agentc/codex-home/sessions/2026/12/20/rollout-2026-12-20T11-00-0${index}-${name}.jsonl`,
        contents,
        at,
      );
    }
    for (const id of [FORK, FROM_ELSEWHERE]) {
      const times = { createdAt: minutesAgo(50), updatedAt: minutesAgo(40) };
      const meta = { id, cwd: folder, agent: "codex", wantModel: "gpt-5", title: "", ...times };
      const items = [{ kind: "user", ts: minutesAgo(45), text: "What agentc knew" }];
      yield* save(
        `.local/state/agentc/sessions/${id}.json`,
        JSON.stringify({ meta, items: id === FORK ? [] : items }),
        minutesAgo(40),
      );
    }

    yield* start;
    expect((yield* projections.listActiveShellIndex()).length).toBe(2);
    expect(yield* messagesOf(ThreadId.make(`import:codex:${FORK}`))).toEqual([
      "user: Look around",
      "user: Build it better",
    ]);
    // Codex could not open this one, so it gets the text.
    expect(yield* messagesOf(ThreadId.make(`import:codex:${FROM_ELSEWHERE}`))).toEqual([
      "user: What agentc knew",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerFiles)),
);
