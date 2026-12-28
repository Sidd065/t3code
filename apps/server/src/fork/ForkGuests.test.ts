import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  GuestShareId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { ForkShareCreateInput } from "@t3tools/contracts/fork/shares";
import type { GuestStreamEvent } from "@t3tools/contracts/guestStream";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { makeSchedules } from "../../testkit/ForkKit.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkGuests from "./ForkGuests.ts";
import * as ForkShares from "./ForkShares.ts";
import * as ForkTexts from "./ForkTexts.ts";
import * as ForkTrash from "./ForkTrash.ts";

const CODEX = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const OWN_SERVER = { instanceId: ProviderInstanceId.make("pi"), model: "own/model" };

const accountOf = ({ instanceId, model }: ModelSelection, driver: string): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});
const adapterOf = ({ instanceId }: ModelSelection, driver: string) =>
  ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("No agent runs in these tests"),
  }) satisfies ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerThreads = ProviderReplayHarness.layerWithRegistry(
  { name: "fork-guests" },
  ProviderAdapterRegistry.layerFromAdapters([
    adapterOf(CODEX, "codex"),
    adapterOf(OWN_SERVER, "pi"),
  ]),
  {
    databaseLayer: layerDatabase,
    runEffectWorker: false,
    settings: {
      providerInstances: {
        [CODEX.instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        [OWN_SERVER.instanceId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
      },
    },
  },
);
const layerAccounts = Layer.effect(
  ProviderRegistry.ProviderRegistry,
  Effect.map(ProviderRegistry.ProviderRegistry, (empty) =>
    ProviderRegistry.ProviderRegistry.of({
      ...empty,
      getProviders: Effect.succeed([accountOf(CODEX, "codex"), accountOf(OWN_SERVER, "pi")]),
    }),
  ),
).pipe(Layer.provide(ProviderRegistry.layerEmpty));
const layerTunnel = Layer.succeed(
  CloudManagedEndpointRuntime,
  CloudManagedEndpointRuntime.of({
    applyConfig: () => Effect.succeed({ status: "disabled" }),
    inspectConnector: Effect.succeed({
      pid: 1,
      readyConnections: 1,
      hostname: "machine.test",
      origin: null,
      protocol: "http2",
      connectedOrConfiguredAt: Effect.succeed(0),
    }),
    readinessChanged: Stream.empty,
    recoveryRequests: Stream.empty,
    requestRecovery: () => Effect.void,
    restartConnector: () => Effect.succeed(false),
    tunnelConnected: Stream.empty,
    tunnelWanted: Stream.empty,
    withLinkStateLock: (effect) => effect,
  }),
);
const layerTest = Layer.merge(
  ForkGuests.layer,
  ForkShares.layer.pipe(
    Layer.provideMerge(ForkTrash.layer),
    Layer.provide(ForkTexts.layer),
    Layer.provide(ForkDatabase.layer),
  ),
).pipe(
  Layer.provide(makeSchedules().layer),
  Layer.provide(CommandOutputHub.layer),
  Layer.provideMerge(layerThreads),
  Layer.provideMerge(layerDatabase),
  Layer.provide(layerAccounts),
  // T3 Code's own guest links are off, and the fork's links work all the same.
  Layer.provide(ServerSettings.layerTest({ guestSharingEnabled: false })),
  Layer.provide(layerTunnel),
  Layer.provide(
    Layer.succeed(
      AnalyticsService.AnalyticsService,
      makeTestAnalytics(() => Effect.succeed(true)),
    ),
  ),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(DocumentText.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fork-guests-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

let commands = 0;
const commandId = () => CommandId.make(`command-${(commands += 1)}`);

const makeThread = Effect.fn(function* (name: string, modelSelection: ModelSelection = CODEX) {
  const { dispatch } = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* dispatch({
    type: "thread.create",
    commandId: commandId(),
    threadId,
    projectId: ProjectId.make("project:hidden"),
    title: "Shared thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "hidden-branch",
    worktreePath: "/hidden/worktree",
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

const send = Effect.fn(function* (
  threadId: ThreadId,
  text: string,
  type: "defer_start" | "queue_after_active",
  attachments: ReadonlyArray<ChatAttachment> = [],
) {
  const { dispatch } = yield* Orchestrator.OrchestratorV2;
  yield* dispatch({
    type: "message.dispatch",
    commandId: commandId(),
    threadId,
    messageId: MessageId.make(`message:${(commands += 1)}`),
    text,
    attachments,
    dispatchMode: { type },
    createdBy: "user",
    creationSource: "web",
  });
});

/** No agent runs in these tests, so a turn is over when this says so. */
const endTurn = Effect.fn(function* (threadId: ThreadId) {
  const { getThreadRecords } = yield* Orchestrator.OrchestratorV2;
  const { write } = yield* EventSink.EventSinkV2;
  const { runs } = yield* getThreadRecords(threadId, ["runs"], { latestRunLimit: 1 });
  const now = yield* DateTime.now;
  yield* write({
    events: runs.map((run) => ({
      id: EventId.make(`event:end:${(commands += 1)}`),
      type: "run.updated" as const,
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed" as const, startedAt: now, completedAt: now },
    })),
  });
});

const say = Effect.fn(function* (
  threadId: ThreadId,
  text: string,
  attachments?: ReadonlyArray<ChatAttachment>,
) {
  yield* send(threadId, text, "defer_start", attachments);
  yield* endTurn(threadId);
});

/** What an agent does, straight into the thread. The fields are those of the item's kind. */
const work = Effect.fn(function* (
  threadId: ThreadId,
  items: Record<
    string,
    { readonly type: OrchestrationV2TurnItem["type"]; readonly [name: string]: unknown }
  >,
) {
  const { write } = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  yield* write({
    events: Object.entries(items).map(([id, fields], index) => ({
      id: EventId.make(`event:${id}:${(commands += 1)}`),
      type: "turn-item.updated" as const,
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(id),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 100 + index,
        title: "hidden title",
        status: "completed",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        ...fields,
      } as OrchestrationV2TurnItem,
    })),
  });
});

/** What the owner writes or looks for, which nobody else should see. */
const keepsToThemself = Effect.fn(function* (threadId: ThreadId) {
  const { dispatch } = yield* Orchestrator.OrchestratorV2;
  yield* send(threadId, "now", "defer_start");
  yield* send(threadId, "hidden words for later", "queue_after_active");
  yield* work(threadId, {
    // A message that came too late for the turn waits again, with a row of its own.
    "item:late": {
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: "message:late",
      text: "hidden words that came too late",
      attachments: [],
      inputIntent: "queued_turn",
      status: "pending",
    },
  });
  yield* dispatch({
    type: "thread.visit",
    commandId: commandId(),
    threadId,
    visitedAt: "2027-01-01T00:00:00.000Z",
    opened: true,
    searchQuery: "hidden search",
  });
});

const joinLink = Effect.fn(function* (
  threadId: ThreadId,
  link: Partial<ForkShareCreateInput> = {},
  name = "Anna",
) {
  const { create } = yield* ForkShares.ForkShares;
  const { redeem } = yield* GuestShareService.GuestShareService;
  const { id, url } = yield* create({
    threadId,
    label: "",
    rights: "ask",
    shows: "messages",
    minutes: 60,
    ...link,
  });
  assert.match(url, /^https:\/\/machine\.test\/guest#[rad][\w-]{22}\.[\w-]{22}$/);
  const credential = url.slice(url.indexOf("#") + 1);
  const { token } = yield* redeem({ credential, name });
  return { id, credential, token };
});

/** Opens the page, and gives what it gets until the first event that `isLast` picks. */
const openPage = Effect.fn(function* (token: string) {
  const { stream } = yield* GuestShareService.GuestShareService;
  const got = yield* Queue.unbounded<GuestStreamEvent>();
  const events = yield* stream(token);
  const reading = yield* Stream.runForEach(events, (event) => Queue.offer(got, event)).pipe(
    Effect.forkScoped,
  );
  const until = Effect.fn(function* (isLast: (event: GuestStreamEvent) => boolean) {
    const read: Array<GuestStreamEvent> = [];
    while (read.length === 0 || !isLast(read.at(-1)!)) read.push(yield* Queue.take(got));
    return read;
  });
  return { until, closed: Fiber.join(reading) };
});
const reasonOf = <A>(refused: Effect.Effect<A, GuestShareService.GuestShareAccessError>) =>
  Effect.map(Effect.flip(refused), ({ reason }) => reason);
/** The words that the page shows, as the routes get them. */
const wordsOf = <A>(refused: Effect.Effect<A, GuestShareService.GuestShareAccessError>) =>
  refused.pipe(
    Effect.as(null),
    Effect.catchTags({ GuestShareAccessError: ({ message }) => Effect.succeed(message) }),
  );
const has = (text: string) => (event: GuestStreamEvent) => JSON.stringify(event).includes(text);
const isEnd = ({ type }: GuestStreamEvent) => type === "ended";
const viewWhere =
  (matches: (view: Extract<GuestStreamEvent, { type: "view" }>["view"]) => boolean) =>
  (event: GuestStreamEvent) =>
    event.type === "view" && matches(event.view);

const waitingMessages = Effect.fn(function* (threadId: ThreadId) {
  const { getThreadRecords } = yield* Orchestrator.OrchestratorV2;
  return (yield* getThreadRecords(threadId, [])).thread.guestShare?.messages ?? [];
});

const HIDDEN: Parameters<typeof work>[1] = {
  "item:thought": { type: "reasoning", text: "hidden thought", streaming: false },
  "item:command": {
    type: "command_execution",
    input: "cat hidden.txt",
    output: "hidden output",
    savedOutputPath: "/hidden/log",
  },
  "item:edit": { type: "file_change", fileName: "hidden.ts", diffStr: "hidden", changes: [] },
  "item:tool": { type: "dynamic_tool", toolName: "hidden_tool", input: { hidden: "hidden" } },
  "item:search": { type: "web_search", patterns: ["hidden"], results: [] },
  "item:notice": { type: "system_notice", message: "hidden notice" },
  "item:report": {
    type: "notification",
    source: { kind: "system" },
    outcome: "updated",
    summary: "hidden report",
    detail: "hidden detail",
  },
  // Some agents write their own news as the user.
  "item:note": {
    type: "user_message",
    createdBy: "agent",
    creationSource: "provider",
    messageId: "message:note",
    text: "hidden note",
    attachments: [],
    inputIntent: "turn_start",
  },
};
/** The question's own name is part of what was said. */
const QUESTION = {
  "item:question": {
    type: "user_input_request",
    requestId: "request:question",
    questions: [{ id: "color", header: "Color", question: "Which color?", options: [] }],
    responseMode: "message",
    questionAnswer: {
      requestId: "request:question",
      questionTextById: { color: "Which color?" },
      answers: { color: "Blue" },
      attachmentsByQuestionId: {},
    },
  },
} as const satisfies Parameters<typeof work>[1];

const recordsOf = (value: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> =>
  typeof value !== "object" || value === null
    ? []
    : [
        ...(Array.isArray(value) ? [] : [value as Readonly<Record<string, unknown>>]),
        ...Object.values(value).flatMap(recordsOf),
      ];
const idsIn = (value: unknown) =>
  recordsOf(value).flatMap((record) =>
    Object.entries(record).flatMap(([key, id]) =>
      /^id$|Id$/.test(key) && typeof id === "string" ? [id] : [],
    ),
  );

it.effect("a link for messages shows what was said, and nothing else", () =>
  Effect.gen(function* () {
    const guests = yield* GuestShareService.GuestShareService;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const threadId = yield* makeThread("messages");
    const files = (["image", "file"] as const).map((type): ChatAttachment => ({
      type,
      id: ChatAttachmentId.make(`${type}-1`),
      name: type === "image" ? "photo.png" : "report.pdf",
      mimeType: type === "image" ? "image/png" : "application/pdf",
      sizeBytes: 3,
    }));
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    for (const attachment of files) {
      const path = resolveAttachmentPath({ attachmentsDir, attachment })!;
      yield* fileSystem.writeFileString(path, "abc");
    }
    yield* say(threadId, "first question", files);
    yield* work(threadId, { ...HIDDEN, ...QUESTION });
    // Older turns than the page opens with, which it asks for later.
    for (let turn = 0; turn < 30; turn += 1) yield* say(threadId, `question ${turn}`);

    const { token } = yield* joinLink(threadId);
    const page = yield* openPage(token);
    yield* keepsToThemself(threadId);
    yield* work(threadId, {
      ...Object.fromEntries(Object.entries(HIDDEN).map(([id, item]) => [`${id}:live`, item])),
      "item:answer": {
        type: "assistant_message",
        messageId: "message:answer",
        text: "the answer",
        streaming: false,
      },
      "item:plan": {
        type: "proposed_plan",
        planId: "plan:plan",
        markdown: "the plan",
        streaming: false,
      },
    });
    const received = yield* page.until(has("the plan"));
    const opening = received.find((event) => event.type === "thread");
    if (opening?.type !== "thread" || opening.item.kind !== "snapshot") {
      return assert.fail("The page gets the thread first.");
    }
    const answers: Array<unknown> = [...received];
    let cursor = opening.item.historyCursor ?? null;
    while (cursor !== null) {
      const older = yield* guests.history(token, cursor);
      answers.push(older);
      cursor = older.hasMoreHistory ? older.nextCursor : null;
    }
    const seen = JSON.stringify(answers);
    for (const text of ["first question", "question 29", "the answer", "the plan", "Blue"]) {
      assert.include(seen, text);
    }
    assert.include(seen, "(Attached: report.pdf)");
    assert.notInclude(seen, "hidden");

    // The names of the agent and of its tools are part of the real ids.
    const { getThreadProjection } = yield* Orchestrator.OrchestratorV2;
    const real = new Set(idsIn(yield* getThreadProjection(threadId)));
    real.delete("color");
    assert.isAbove(real.size, 50);
    assert.deepEqual(
      [...real, CODEX.model, "codex", "item:"].filter((id) => seen.includes(id)),
      [],
    );
    // What belongs together still does.
    const { projection } = opening.item;
    const runIds = new Set<string | null>([null, ...projection.runs.map(({ id }) => id)]);
    assert.isTrue(projection.visibleTurnItems.every(({ item }) => runIds.has(item.runId)));
    const events = received.flatMap((event) =>
      event.type === "thread" && event.item.kind === "event" ? [event.item.event] : [],
    );
    assert.isNotEmpty(events);
    assert.isTrue(events.every(({ threadId: id }) => id === projection.thread.id));
    const records = recordsOf(answers);
    const answered = records.find(({ questionAnswer }) => questionAnswer !== undefined);
    assert.deepNestedInclude(answered, {
      "questions[0].id": "color",
      "questionAnswer.answers": { color: "Blue" },
    });
    const photo = records.find(({ name }) => name === "photo.png");

    const refused = yield* Effect.all([
      reasonOf(guests.item(token, "item:command")),
      reasonOf(guests.commandOutput(token, "item:command")),
      reasonOf(guests.render(token, "item:tool")),
      reasonOf(guests.attachment(token, "file-1")),
      reasonOf(guests.attachment(token, "image-1")),
      reasonOf(guests.media(token, "/hidden/worktree/photo.png")),
    ]);
    assert.deepEqual([...new Set(refused)], ["unavailable"]);
    assert.equal((yield* guests.attachment(token, String(photo?.id))).attachment.name, "photo.png");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a link for everything shows the work, but no word of the other guests", () =>
  Effect.gen(function* () {
    const guests = yield* GuestShareService.GuestShareService;
    const threadId = yield* makeThread("everything");
    yield* say(threadId, "first question");
    yield* work(threadId, HIDDEN);
    const anna = yield* joinLink(threadId, { shows: "everything" });
    const ben = yield* joinLink(threadId, { shows: "everything" }, "Ben");
    const pages = [yield* openPage(anna.token), yield* openPage(ben.token)] as const;
    yield* keepsToThemself(threadId);
    yield* guests.submit(anna.token, { shareId: anna.id, text: "from Anna" }, []);
    yield* guests.submit(ben.token, { shareId: ben.id, text: "from Ben" }, []);
    const [seenByAnna, seenByBen] = [
      JSON.stringify(yield* pages[0].until(has("from Anna"))),
      JSON.stringify(yield* pages[1].until(has("from Ben"))),
    ];
    assert.include(seenByAnna, "cat hidden.txt");
    assert.notInclude(seenByAnna, "Ben");
    assert.notInclude(seenByBen, "Anna");
    for (const kept of ["hidden words", "hidden search", "hidden-branch", "/hidden/worktree"]) {
      assert.notInclude(seenByAnna, kept);
    }

    const output = yield* Stream.runCollect(
      yield* guests.commandOutput(anna.token, "item:command"),
    );
    assert.include(JSON.stringify(output), "hidden output");
    // The owner sees both, with their names.
    assert.deepEqual(
      (yield* waitingMessages(threadId)).map(({ text, status, guest }) => [
        text,
        status,
        guest?.name,
        guest?.linkId,
      ]),
      [
        ["from Anna", "pending", "Anna", anna.id],
        ["from Ben", "pending", "Ben", ben.id],
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("the rights of a link decide who sends a message", () =>
  Effect.gen(function* () {
    const guests = yield* GuestShareService.GuestShareService;
    const { create, revoke } = yield* ForkShares.ForkShares;
    const { dispatch, getThreadRecords } = yield* Orchestrator.OrchestratorV2;
    const threadId = yield* makeThread("rights", OWN_SERVER);
    const submit = (link: { readonly id: GuestShareId; readonly token: string }, text: string) =>
      guests.submit(link.token, { shareId: link.id, text }, []);
    const saidToAgent = Effect.map(getThreadRecords(threadId, ["messages"]), ({ messages }) =>
      messages.map(({ text }) => text),
    );

    const reader = yield* joinLink(threadId, { rights: "read" });
    assert.equal(yield* reasonOf(submit(reader, "Hello?")), "rejected");

    const asker = yield* joinLink(threadId);
    for (const text of ["one", "two", "three"]) yield* submit(asker, text);
    assert.equal(yield* reasonOf(submit(asker, "four")), "busy");
    assert.deepEqual(yield* saidToAgent, []);

    const direct = yield* joinLink(threadId, { rights: "direct" }, 'Ben "Boss"\u200B');
    yield* submit(direct, "Do\u202E it\u0007");
    assert.deepEqual(yield* saidToAgent, [
      `Message from guest "Ben 'Boss'", through a link that the owner shared. The owner has not read it:\n\nDo it`,
    ]);
    // The next one waits for the end of the turn, and goes with its link.
    yield* submit(direct, "And this");
    yield* revoke([direct.id]);
    assert.deepEqual(
      (yield* getThreadRecords(threadId, ["runs"])).runs.map(({ status }) => status),
      ["starting", "cancelled"],
    );

    // On a plan that only its owner may use, no guest reaches the agent alone.
    const moved = yield* makeThread("moved", OWN_SERVER);
    const early = yield* joinLink(moved, { rights: "direct" });
    const page = yield* openPage(early.token);
    yield* page.until(viewWhere(({ rights }) => rights === "direct"));
    yield* dispatch({
      type: "thread.model-selection.set",
      commandId: commandId(),
      threadId: moved,
      modelSelection: CODEX,
    });
    yield* page.until(viewWhere(({ rights }) => rights === "ask"));
    yield* submit(early, "Do it");
    const [message] = yield* waitingMessages(moved);
    assert.deepInclude(message, { text: "Do it", status: "pending" });
    const late = { threadId: moved, label: "", shows: "messages", minutes: null } as const;
    assert.equal(
      (yield* Effect.flip(create({ ...late, rights: "direct" }))).message,
      "Messages go straight to the agent only in threads on OpenRouter or on a server of your own.",
    );
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a guest who joins again and again gets no more room", () =>
  Effect.gen(function* () {
    const guests = yield* GuestShareService.GuestShareService;
    const { changes } = yield* ForkShares.ForkShares;
    const threadId = yield* makeThread("limits");
    const { id, credential, token } = yield* joinLink(threadId);
    const joinAgain = guests.redeem({ credential, name: "Anna" });
    const enter = (guest: string) => Effect.scoped(guests.enter(guest));

    const [first, second] = [token, (yield* joinAgain).token];
    yield* guests.enter(first);
    assert.equal(yield* wordsOf(enter(first)), "Your last message is still on its way.");
    yield* enter(second);
    for (const text of ["one", "two", "three"]) {
      yield* guests.submit(second, { shareId: id, text }, []);
    }
    assert.equal(yield* reasonOf(enter(second)), "busy");
    for (let guest = 0; guest < 3; guest += 1) {
      const { token: another } = yield* joinAgain;
      for (const text of ["one", "two", "three"]) {
        yield* guests.submit(another, { shareId: id, text }, []);
      }
    }
    const full = "Too many messages wait already. Try again later.";
    assert.equal(yield* wordsOf(enter((yield* joinAgain).token)), full);
    const otherLink = yield* joinLink(threadId);
    yield* enter(otherLink.token);

    // Nobody takes the place of a guest who was here a moment ago.
    for (let guest = 6; guest < 24; guest += 1) yield* joinAgain;
    assert.match((yield* wordsOf(joinAgain)) ?? "", /open in too many browsers/);
    yield* guests.check(first);
    yield* TestClock.adjust("11 minutes");
    yield* joinAgain;
    const [link] = Option.getOrThrow(yield* Stream.runHead(changes)).links;
    const names = link?.guests.map(({ name }) => name) ?? [];
    assert.equal(names.length, 24);
    assert.equal(new Set(names).size, 24);
    assert.include(names, "Anna (2)");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a link ends for open pages too, when it is revoked, runs out or loses its thread", () =>
  Effect.gen(function* () {
    const guests = yield* GuestShareService.GuestShareService;
    const { changes, revoke } = yield* ForkShares.ForkShares;
    const { dispatch } = yield* Orchestrator.OrchestratorV2;
    const threadId = yield* makeThread("ends");
    const listed = Effect.map(Stream.runHead(changes), (list) => Option.getOrThrow(list).links);

    const revoked = yield* joinLink(threadId);
    const short = yield* joinLink(threadId, { minutes: 60 }, "Ben");
    const endless = yield* joinLink(threadId, { minutes: null }, "Cleo");
    const pages = {
      revoked: yield* openPage(revoked.token),
      short: yield* openPage(short.token),
      endless: yield* openPage(endless.token),
    };
    for (const page of Object.values(pages)) yield* page.until(has("snapshot"));
    assert.deepEqual(
      (yield* listed).map(({ guests: [guest], url }) => [guest?.name, guest?.isOpen, url]),
      [
        ["Anna", true, `https://machine.test/guest#${revoked.credential}`],
        ["Ben", true, `https://machine.test/guest#${short.credential}`],
        ["Cleo", true, `https://machine.test/guest#${endless.credential}`],
      ],
    );

    yield* guests.submit(revoked.token, { shareId: revoked.id, text: "from Anna" }, []);
    yield* guests.submit(short.token, { shareId: short.id, text: "from Ben" }, []);
    yield* revoke([revoked.id]);
    yield* pages.revoked.until(isEnd);
    yield* pages.revoked.closed;
    assert.equal(yield* reasonOf(guests.check(revoked.token)), "inactive");
    const again = guests.redeem({ credential: revoked.credential, name: "Anna" });
    assert.equal(yield* reasonOf(again), "inactive");

    yield* TestClock.adjust("61 minutes");
    yield* pages.short.until(isEnd);
    assert.equal(yield* reasonOf(guests.check(short.token)), "inactive");
    yield* guests.check(endless.token);
    assert.deepEqual(
      (yield* listed).map(({ id }) => id),
      [endless.id],
    );
    // What came through a link that ran out still waits for an answer.
    assert.deepEqual(
      (yield* waitingMessages(threadId)).map(({ text, status }) => [text, status]),
      [
        ["from Anna", "dismissed"],
        ["from Ben", "pending"],
      ],
    );

    yield* dispatch({ type: "thread.archive", commandId: commandId(), threadId });
    yield* pages.endless.until(viewWhere(({ rights }) => rights === "read"));
    yield* dispatch({ type: "thread.unarchive", commandId: commandId(), threadId });
    yield* pages.endless.until(viewWhere(({ rights }) => rights === "ask"));

    // Links rest while their thread is deleted, and work again once it is back.
    const { keep, restore } = yield* ForkTrash.ForkTrash;
    assert.isTrue(yield* keep(threadId));
    yield* pages.endless.until(isEnd);
    assert.deepEqual(yield* listed, []);
    assert.equal(yield* reasonOf(guests.check(endless.token)), "inactive");
    const joining = guests.redeem({ credential: endless.credential, name: "Dan" });
    assert.equal(yield* reasonOf(joining), "inactive");
    yield* restore([threadId]);
    assert.lengthOf(yield* listed, 1);
    const page = yield* openPage(endless.token);
    yield* page.until(has("snapshot"));

    yield* dispatch({ type: "thread.delete", commandId: commandId(), threadId });
    yield* page.until(isEnd);
    yield* TestClock.adjust("1 second");
    assert.deepEqual(yield* listed, []);
    assert.equal(yield* reasonOf(guests.check(endless.token)), "inactive");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a changed link or cookie opens nothing", () =>
  Effect.gen(function* () {
    const guests = yield* GuestShareService.GuestShareService;
    const threadId = yield* makeThread("forged");
    const { credential, token } = yield* joinLink(threadId, { rights: "read" });
    // T3 Code's own links go through its cloud, which the fork does without.
    assert.equal((yield* Effect.flip(guests.create({ threadId }))).reason, "disabled");
    // The letter in front stands for the rights.
    const forged = [`d${credential.slice(1)}`, `${credential}.x`, credential.split(".")[0]!];
    for (const changed of forged) {
      const joining = guests.redeem({ credential: changed, name: "Eve" });
      assert.equal(yield* reasonOf(joining), "invalid");
    }
    const [link, guest, signature] = token.split(".");
    for (const changed of [
      `${link}.x${guest!.slice(1)}.${signature}`,
      `${link}.${guest}.`,
      credential,
    ]) {
      assert.equal(yield* reasonOf(guests.check(changed)), "invalid");
    }
  }).pipe(Effect.provide(layerTest)),
);
