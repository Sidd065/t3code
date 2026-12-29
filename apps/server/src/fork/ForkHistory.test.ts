import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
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
import { resolveAttachmentPathById } from "../attachmentStore.ts";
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

const entryAt = (at: number) => `entry-${at}`;

const transcript = (cwd: string, said: ReadonlyArray<Said>, sessionId = CHAT) =>
  said
    .map(({ role, text, at }) =>
      JSON.stringify({
        type: role,
        cwd,
        sessionId,
        uuid: entryAt(at),
        entrypoint: "cli",
        timestamp: DateTime.formatIso(DateTime.makeUnsafe(at)),
        message: {
          role,
          content: [{ type: "text", text }],
          ...(role === "assistant" && { model: "claude-old" }),
        },
      }),
    )
    .join("\n");

/** What Codex writes for its own words: most of them twice, those between two steps once. */
const answer = (text: string, delivery?: "async") => [
  ...(delivery === undefined
    ? [
        {
          type: "response_item",
          payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
        },
      ]
    : []),
  {
    type: "event_msg",
    payload: {
      type: "item_completed",
      item: { type: "AgentMessage", content: [{ type: "Text", text }], delivery },
    },
  },
];

/** What Codex writes. `base` is the file it builds on, with its id. */
const rollout = (
  id: string,
  cwd: string,
  texts: ReadonlyArray<string>,
  options: {
    readonly provider?: string;
    readonly base?: { readonly id: string; readonly file: string };
    readonly answers?: ReadonlyArray<object>;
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
    ...(options.answers ?? []),
  ]
    .map((record) => `${JSON.stringify(record)}\n`)
    .join("");

const accountOf = (
  driver: string,
  model: string,
  status: "authenticated" | "unauthenticated",
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

/** A machine with a home folder of its own, on which the server can start more than once. */
const machineWith = Effect.fnUntraced(function* (accounts: ReadonlyArray<ServerProvider>) {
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
  const layerAccounts = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.map(ProviderRegistry.ProviderRegistry, (empty) =>
      ProviderRegistry.ProviderRegistry.of({ ...empty, getProviders: Effect.succeed(accounts) }),
    ),
  ).pipe(Layer.provide(ProviderRegistry.layerEmpty));

  const start = Effect.gen(function* () {
    const services = yield* Layer.build(
      ForkRuntime.layerServices.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            layerAccounts,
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

  const { attachmentsDir } = Context.get(server, ServerConfig.ServerConfig);

  return {
    home,
    folder,
    save,
    start,
    projections,
    /** What the thread's messages carry, as the apps ask for it. */
    filesOf: Effect.fnUntraced(function* (threadId: ThreadId) {
      const records = yield* projections.getThreadRecords(threadId, ["messages", "turnItems"]);
      const attached = records.messages.flatMap(({ attachments }) => attachments);
      const shown = records.turnItems.flatMap((item) =>
        item.type === "user_message" ? item.attachments : [],
      );
      expect(shown).toEqual(attached);
      return yield* Effect.forEach(attached, ({ type, id, name }) => {
        const file = resolveAttachmentPathById({ attachmentsDir, attachmentId: id });
        return fs
          .readFileString(file ?? "")
          .pipe(Effect.map((contents) => `${type} ${name}: ${contents}`));
      });
    }),
    orchestrator: Context.get(server, Orchestrator.OrchestratorV2),
    messagesOf: (threadId: ThreadId) =>
      projections
        .getThreadRecords(threadId, ["messages"])
        .pipe(Effect.map(({ messages }) => messages.map(({ role, text }) => `${role}: ${text}`))),
  };
});

const machine = machineWith([
  accountOf("claudeAgent", "claude-old", "authenticated"),
  accountOf("pi", "vendor/model-2", "authenticated"),
]);

const layerFiles = NodeServices.layer;

it.effect(
  "waits for the first configured start before importing old and terminal conversations",
  () =>
    Effect.gen(function* () {
      const { home, folder, save, start, projections, messagesOf } = yield* machine;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const at = minutesAgo(12);
      const title = "Use the configured account";
      const meta = { id: CHAT, agent: "claude", cwd: folder, title, createdAt: at, updatedAt: at };
      const items = [{ kind: "user", text: title, ts: at }];
      yield* save(`.local/state/agentc/sessions/${CHAT}.json`, JSON.stringify({ meta, items }), at);
      const said = [{ role: "user", text: "From the terminal", at }] as const;
      yield* save(`.claude/projects/work/${FORK}.jsonl`, transcript(folder, said, FORK), at);
      yield* save("t3/hold-history", "", NOW);
      const staged = yield* start;
      yield* fs.remove(path.join(home, "t3", "hold-history"));
      yield* staged.look;
      expect(yield* projections.listActiveShellIndex()).toHaveLength(0);
      yield* start;
      yield* start;
      expect(yield* projections.listActiveShellIndex()).toHaveLength(2);
      expect(yield* messagesOf(ThreadId.make(`import:claudeAgent:${CHAT}`))).toEqual([
        `user: ${title}`,
      ]);
      expect(yield* messagesOf(ThreadId.make(`import:claudeAgent:${FORK}`))).toEqual([
        "user: From the terminal",
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerFiles)),
);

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

it.effect("goes on where the owner went back to in agentc, unless something followed", () =>
  Effect.gen(function* () {
    const { folder, save, start, projections, messagesOf } = yield* machine;
    const kept: ReadonlyArray<Said> = [
      { role: "user", text: "Fix the build", at: minutesAgo(30) },
      { role: "assistant", text: "Fixed.", at: minutesAgo(29) },
    ];
    const takenBack: ReadonlyArray<Said> = [
      { role: "user", text: "Delete the old one", at: minutesAgo(20) },
      { role: "assistant", text: "Deleting it.", at: minutesAgo(19) },
    ];
    const next: Said = { role: "user", text: "Keep the old one", at: minutesAgo(10) };
    const compacted = `\n${JSON.stringify({ type: "system", subtype: "compact_boundary" })}`;
    const rewound = Effect.fnUntraced(function* (
      id: string,
      shown: ReadonlyArray<Said>,
      written: ReadonlyArray<Said>,
      end = "",
    ) {
      const meta = {
        id,
        cwd: folder,
        agent: "claude",
        title: "The build",
        resumeAt: entryAt(minutesAgo(29)),
        createdAt: minutesAgo(30),
        updatedAt: minutesAgo(5),
      };
      const items = shown.map(({ role, text, at }) => ({
        kind: role === "user" ? "user" : "agent",
        ts: at,
        text,
      }));
      const file = `${transcript(folder, written, id)}${end}`;
      yield* save(`.claude/projects/work/${id}.jsonl`, file, minutesAgo(5));
      yield* save(`.local/state/agentc/sessions/${id}.json`, JSON.stringify({ meta, items }), NOW);
      return ThreadId.make(`import:claudeAgent:${id}`);
    });
    const open = yield* rewound(CHAT, kept, [...kept, ...takenBack]);
    const all = [...kept, ...takenBack, next];
    const goneOn = yield* rewound(FORK, [...kept, next], all);
    const gone = yield* rewound(ORIGINAL, kept, [...kept, ...takenBack], compacted);

    const server = yield* start;
    const headOf = (threadId: ThreadId) =>
      projections
        .getThreadRecords(threadId, ["providerThreads"])
        .pipe(
          Effect.map(
            ({ providerThreads }) => providerThreads[0]?.nativeConversationHeadRef ?? null,
          ),
        );
    const texts = (said: ReadonlyArray<Said>) => said.map(({ role, text }) => `${role}: ${text}`);
    expect(yield* messagesOf(open)).toEqual(texts(kept));
    expect(yield* headOf(open)).toMatchObject({ nativeId: entryAt(minutesAgo(29)) });
    expect(yield* messagesOf(goneOn)).toEqual(texts(all));
    expect(yield* headOf(goneOn)).toBeNull();
    expect(yield* messagesOf(gone)).toEqual(texts([...kept, ...takenBack]));
    expect(yield* headOf(gone)).toBeNull();

    // A terminal knows nothing of that and goes on from the end.
    yield* save(`.claude/projects/work/${CHAT}.jsonl`, transcript(folder, all), minutesAgo(4));
    yield* server.look;
    expect(yield* messagesOf(open)).toEqual(texts(all));
    expect(yield* headOf(open)).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(layerFiles)),
);

/** How agentc keeps what the agent asked. */
const card = (ts: number, chosen: string, answer: object) => ({
  kind: "perm",
  ts,
  perm: {
    chosen,
    answer,
    input: {
      questions: [
        {
          question: "Which color?",
          options: [
            { label: "Red", description: "Like a brick" },
            { label: "Blue", description: "Like the sea" },
          ],
        },
        { question: "Which day?", options: [{ label: "Friday" }] },
      ],
    },
  },
});

it.effect("takes over what only agentc knew, once", () =>
  Effect.gen(function* () {
    const { home, folder, save, start, projections, messagesOf, filesOf } = yield* machine;
    const agentc = ".local/state/agentc";
    const saved = (id: string, meta: object, items: ReadonlyArray<object>) =>
      save(
        `${agentc}/sessions/${id}.json`,
        JSON.stringify({ meta: { id, cwd: folder, ...meta }, seq: 1, items }),
        minutesAgo(20),
      );
    yield* save(`${agentc}/attachments/${CHAT}/1.png`, "a plan", minutesAgo(30));
    yield* save(`${agentc}/attachments/${CHAT}/2.pdf`, "an offer", minutesAgo(27));
    yield* save("work/notes.txt", "not attached, only named", minutesAgo(30));
    yield* save(
      `.claude/projects/work/${CHAT}.jsonl`,
      transcript(folder, [
        { role: "user", text: "Show it to Dana", at: minutesAgo(45) },
        { role: "assistant", text: "Shown.", at: minutesAgo(44) },
        { role: "user", text: "Go on\nwith the build\n\n/tmp/plan.md", at: minutesAgo(30) },
        { role: "assistant", text: "Fixed.", at: minutesAgo(29) },
      ]),
      minutesAgo(29),
    );
    yield* saved(
      CHAT,
      {
        agent: "claude",
        title: "The build",
        titleAuto: true,
        titleLocked: true,
        note: "Ask about the tests",
        createdAt: minutesAgo(90),
        updatedAt: minutesAgo(25),
        asides: [{ question: "How long?", answer: "An hour.", ts: minutesAgo(26) }],
        queue: [{ blocks: [{ type: "text", text: "And then deploy" }] }],
      },
      [
        { kind: "user", ts: minutesAgo(90), text: "Go on with the build" },
        { kind: "tool", ts: minutesAgo(89), payload: { deep: [{ output: "…" }] } },
        // agentc read this one once more later on
        { kind: "agent", ts: minutesAgo(25), text: "Fixed." },
        { kind: "user", ts: minutesAgo(45), text: "Show it to Dana" },
        { kind: "agent", ts: minutesAgo(25), text: "Shown." },
        card(minutesAgo(40), "answer", {
          answers: { "Which day?": "Friday", "Which color?": "Blue, but dark" },
        }),
        card(minutesAgo(39), "deny", {}),
        { kind: "perm", ts: minutesAgo(38), perm: { chosen: "allow", tool: "Bash" } },
        {
          kind: "perm",
          ts: minutesAgo(37),
          perm: {
            input: { plan: "1. Paint it" },
            answer: { message: "Sand first" },
          },
        },
        {
          kind: "user",
          ts: minutesAgo(30),
          text: "Go on \nwith the build",
          blocks: [
            { type: "image", uri: `att:${CHAT}/1.png`, name: "Plan.png", mime: "image/png" },
            {
              type: "link",
              uri: `file://${folder}/notes.txt`,
              name: "notes.txt",
              mime: "text/plain",
            },
          ],
        },
        { kind: "agent", ts: minutesAgo(29), text: "Fixed." },
        {
          kind: "user",
          ts: minutesAgo(28),
          text: '<cross-session-message from="uds:/1.sock" from-name="Shop" from-mode="bypass">\nIt runs.\n</cross-session-message>',
        },
        {
          kind: "user",
          ts: minutesAgo(27.5),
          text: '<agent-message from="a1">\nA report.\n</agent-message>',
        },
        {
          kind: "user",
          ts: minutesAgo(27),
          text: "Show it to Dana",
          state: "failed",
          blocks: [
            { type: "image", uri: `att:${CHAT}/gone.png`, name: "gone.png", mime: "image/png" },
            {
              type: "link",
              uri: `file://${home}/${agentc}/attachments/${CHAT}/2.pdf`,
              name: "Offer for Dana.PDF",
              mime: "application/pdf",
            },
          ],
        },
      ],
    );
    const other = "01a2853e-0000-7000-8000-000000000001";
    yield* save(`${agentc}/attachments/${other}/1.png`, "a door", minutesAgo(61));
    yield* saved(
      other,
      {
        agent: "codex",
        wantModel: "vendor/the-model",
        title: "Another provider",
        createdAt: minutesAgo(60),
        updatedAt: minutesAgo(55),
      },
      [
        {
          kind: "user",
          ts: minutesAgo(61),
          text: "Are you there?",
          state: "failed",
          blocks: [
            { type: "image", uri: `att:${other}/1.png`, name: "Door.png", mime: "image/png" },
          ],
        },
        { kind: "user", ts: minutesAgo(60), text: "Are you there?", state: "failed" },
        { kind: "user", ts: minutesAgo(58), text: "Are you there?" },
        { kind: "agent", ts: minutesAgo(55), text: "Yes." },
        { kind: "user", ts: minutesAgo(56), text: "Hello from Sam", from: "Sam" },
      ],
    );

    const codexEndpoints = [{ slug: "vendor/the-model", model: "model-2" }];
    yield* save(".config/agentc/config.json", JSON.stringify({ codexEndpoints }), NOW);

    const { texts } = yield* start;
    const threadId = ThreadId.make(`import:claudeAgent:${CHAT}`);
    const otherId = ThreadId.make(`import:agentc:${other}`);
    const conversation = [
      "user: Go on with the build",
      "assistant: Fixed.",
      "user: Show it to Dana",
      "assistant: Shown.",
      "assistant: Which color?\n\n- **Red** Like a brick\n- **Blue** Like the sea",
      "user: Blue, but dark",
      "assistant: Which day?\n\n- **Friday**",
      "user: Friday",
      "assistant: 1. Paint it",
      "user: Sand first",
      "user: Go on\nwith the build\n\n/tmp/plan.md",
      "assistant: Fixed.",
      "user: From “Shop”, another Claude session:\n\nIt runs.",
      "user: Show it to Dana",
      "user: Side question: How long?",
      "assistant: An hour.",
    ];
    expect(yield* messagesOf(threadId)).toEqual(conversation);
    expect(yield* filesOf(threadId)).toEqual([
      "image Plan.png: a plan",
      "file Offer for Dana.PDF: an offer",
    ]);
    expect(yield* filesOf(otherId)).toEqual(["image Door.png: a door"]);
    expect(yield* messagesOf(otherId)).toEqual([
      "user: Are you there?",
      "user: Are you there?",
      "assistant: Yes.",
      "user: From Sam, through a share link:\n\nHello from Sam",
    ]);
    expect(yield* projections.findThread(threadId)).toMatchObject({
      title: "The build",
      modelSelection: { model: "claude-old" },
    });
    expect(yield* projections.findThread(otherId)).toMatchObject({
      modelSelection: { instanceId: "pi", model: "vendor/model-2" },
    });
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

it.effect.each([
  ["authenticated", { instanceId: "codex", model: "gpt-5" }],
  ["unauthenticated", { instanceId: "pi", model: "openrouter/openai/gpt-5" }],
] as const)("takes over a fork of Codex with every file it builds on (%s)", ([status, other]) =>
  Effect.gen(function* () {
    const { folder, save, start, projections, messagesOf } = yield* machineWith([
      accountOf("codex", "gpt-5", status),
      accountOf("pi", "openrouter/openai/gpt-5", "authenticated"),
    ]);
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
        answers: [...answer("Which color?", "async"), ...answer("Built in blue.")],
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
      "assistant: Which color?",
      "assistant: Built in blue.",
    ]);
    // Codex could not open this one. Its text goes to whoever has the model, on this machine.
    const fromElsewhere = ThreadId.make(`import:codex:${FROM_ELSEWHERE}`);
    expect(yield* messagesOf(fromElsewhere)).toEqual(["user: What agentc knew"]);
    expect(yield* projections.findThread(fromElsewhere)).toMatchObject({ modelSelection: other });
    expect(yield* projections.findThread(ThreadId.make(`import:codex:${FORK}`))).toMatchObject({
      modelSelection: { instanceId: "codex", model: "gpt-5" },
    });
  }).pipe(Effect.scoped, Effect.provide(layerFiles)),
);
