/** Runs the fork's services beside a story's server, with accounts that the story controls. */
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  GuestMessageId,
  GuestShareId,
  ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ForkThreadRulePatch, ForkThreadsMoveInput } from "@t3tools/contracts/fork/accounts";
import {
  type ForkPushAction,
  type ForkPushPostContent,
  ForkPushMessage,
} from "@t3tools/contracts/fork/push";
import type { ForkSettingsPatch } from "@t3tools/contracts/fork/settings";
import type { ForkTextKind } from "@t3tools/contracts/fork/texts";
import type { ForkWait, ForkWaitActInput } from "@t3tools/contracts/fork/waits";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { mailboxId } from "@t3tools/shared/fork/shares";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Formatter from "effect/Formatter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../src/auth/ServerSecretStore.ts";
import * as SessionStore from "../src/auth/SessionStore.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as ForkCommandStops from "../src/fork/ForkCommandStops.ts";
import * as ForkDatabase from "../src/fork/ForkDatabase.ts";
import * as ForkFirebase from "../src/fork/ForkFirebase.ts";
import * as ForkFollowUp from "../src/fork/ForkFollowUp.ts";
import * as ForkPush from "../src/fork/ForkPush.ts";
import * as ForkRuntime from "../src/fork/ForkRuntime.ts";
import * as ForkSettings from "../src/fork/ForkSettings.ts";
import type * as ForkShares from "../src/fork/ForkShares.ts";
import * as ForkTexts from "../src/fork/ForkTexts.ts";
import * as ForkThreadRules from "../src/fork/ForkThreadRules.ts";
import * as ForkTrash from "../src/fork/ForkTrash.ts";
import * as ForkWaits from "../src/fork/ForkWaits.ts";
import * as pushBox from "../src/fork/pushBox.ts";
import { ClaudeProviderCapabilities } from "../src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../src/orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../src/provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../src/scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import { partial, summarize } from "./story/Match.ts";
import type { ProviderOps } from "./story/ProviderOps.ts";
import { StepFailed } from "./story/Report.ts";
import {
  Provider,
  Story,
  type StoryProviderConfig,
  type StoryServer,
  type Steps,
} from "./story/Story.ts";
import type { StubTurn } from "./story/StubAdapter.ts";

export const HOUR_MS = 60 * 60_000;
export const MODEL = "test-model";
/** Codex does not have this one. */
export const CLAUDE_MODEL = "claude-model";

/** Accounts of one provider share their conversations, so each resumes what another began. */
const CLAUDE: StoryProviderConfig = {
  driver: "claudeAgent",
  capabilities: ClaudeProviderCapabilities,
  continuationKey: "claude",
  scriptResumeThread: true,
  supportsResumeTurn: true,
  backgroundTasksEndWithProcess: true,
  stopTask: ({ taskId }) => (taskId.startsWith("slow") ? Effect.sleep("30 seconds") : Effect.void),
};
const CODEX: StoryProviderConfig = { driver: "codex", continuationKey: "codex" };
/** Pi with a server of the owner's own, which guests may reach. */
const OWN: StoryProviderConfig = { driver: "pi", continuationKey: "own" };

const ACCOUNTS = { first: CLAUDE, second: CLAUDE, codex: CODEX, own: OWN } as const;
type AccountName = keyof typeof ACCOUNTS;

const modelsOf = (name: AccountName) =>
  ({
    first: [MODEL, CLAUDE_MODEL],
    second: [MODEL, CLAUDE_MODEL],
    codex: [MODEL],
    own: [`own-server/${MODEL}`],
  })[name];

export const selectionOf = (name: AccountName) => ({
  instanceId: ProviderInstanceId.make(name),
  model: modelsOf(name)[0]!,
});

const snapshotOf = (name: AccountName): ServerProvider => ({
  instanceId: ProviderInstanceId.make(name),
  driver: ProviderDriverKind.make(ACCOUNTS[name].driver ?? name),
  displayName: name,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: modelsOf(name).map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
  continuation: { groupKey: ACCOUNTS[name].continuationKey ?? name },
});

export const weekOf = (week: {
  readonly usedPercent: number;
  readonly resetsAt?: string;
}): ServerProviderUsageWindow => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  ...week,
});

/** What Claude Code lists for timers that its agent set. */
export const SCHEDULED_JOB = {
  kind: "command",
  taskId: "claude-session-cron:a1",
  description: "Scheduled job (0 9 * * *)",
} as const;
export const WAKEUP = {
  kind: "background_task",
  taskId: "claude-scheduled-wakeup",
  description: "Scheduled wakeup",
} as const;

/** The text of a command, or a timer. */
type BackgroundTask = string | typeof SCHEDULED_JOB | typeof WAKEUP;
const tasksOf = (tasks: ReadonlyArray<BackgroundTask>) =>
  tasks.map((task, index) =>
    typeof task === "string"
      ? { kind: "command" as const, taskId: `task-${index}`, description: task }
      : task,
  );

/** What Claude's adapter says when its process ended and took this along. */
export const lostWork = (
  { driver, providerThreadId, threadId }: StubTurn,
  ...tasks: ReadonlyArray<BackgroundTask>
) => ({
  type: "background_work.lost" as const,
  driver,
  threadId,
  providerThreadId,
  tasks: tasksOf(tasks),
});
export const losesWork = (threadId: ThreadId, ...tasks: ReadonlyArray<BackgroundTask>): Steps =>
  Story.emit({
    _tag: "ProviderEventBuilder",
    label: `${tasks.length} tasks are lost`,
    threadId,
    build: (turn) => Effect.succeed({ events: [lostWork(turn, ...tasks)] }),
  });

/** The agent got some work done, so the thread is no longer new when its account stops it. */
export const works = (threadId: ThreadId, text = "long work"): Steps => [
  ...Story.runningTurn(threadId, text),
  Story.advance("2 minutes"),
];

/** The account refuses the turn because its limit is used up. */
export const usedUp = (threadId: ThreadId, resetInMs?: number): Steps =>
  Story.emit(
    Provider.turnFailed(threadId, {
      message: "Usage limit reached",
      class: "usage_limit",
      code: "api_error_429",
      ...(resetInMs === undefined ? {} : { resetInMs }),
    }),
  );

/** The session that is still open goes on with its turn. */
export const goesOn = (threadId: ThreadId, account: ProviderOps) => [
  Story.call(account.resumeTurn, { threadId }),
  Story.succeed(account.resumeTurn),
  Story.emit(Provider.turnRunning(threadId)),
];

/** The account opens the conversation that the thread began, mostly on the first one. */
export const opens = (threadId: ThreadId, account: ProviderOps, begunOn: AccountName = "first") => [
  Story.call(account.resumeThread, {
    threadId,
    nativeThreadId: new RegExp(`^native:${begunOn}:`),
  }),
  Story.succeed(account.resumeThread),
];

/** The account opens the conversation and goes on with its turn. */
export const resumesOn = (threadId: ThreadId, account: ProviderOps): Steps => [
  ...opens(threadId, account),
  ...goesOn(threadId, account),
];

/** The agent asks one question, and its turn waits for the answer. */
export function asks(threadId: ThreadId, id: string, ...labels: ReadonlyArray<string>): Steps {
  const options = labels.map((label) => ({ label, description: `This means ${label}` }));
  const question = { id: "q", header: "Clean up", question: "Delete these?", options };
  const request = Provider.userInputRequest(threadId, { id, responseMode: "message" });
  return Story.emit({
    ...request,
    build: (turn, context) =>
      Effect.map(request.build(turn, context), (built) => ({
        ...built,
        events: built.events.map((event) => {
          if (event.type === "runtime_request.updated") {
            const live = { type: "live" as const, providerSessionId: turn.providerSessionId };
            const runtimeRequest = { ...event.runtimeRequest, responseCapability: live };
            return { ...event, runtimeRequest };
          }
          return event.type === "turn_item.updated" && event.turnItem.type === "user_input_request"
            ? { ...event, turnItem: { ...event.turnItem, questions: [question] } }
            : event;
        }),
      })),
  });
}

const PHONE_KEY = Buffer.alloc(32, 7).toString("base64");
const decodeForPhone = Schema.decodeUnknownSync(Schema.fromJsonString(ForkPushMessage));

type PhoneMessage = ForkPushMessage;
type ShownMessage = Extract<PhoneMessage, { readonly type: "show" }>;
/** What a phone shows, with the labels of what can be tapped, and "unlocked" where it must be. */
type ExpectedMessage =
  | (Partial<Omit<ShownMessage, "type" | "at" | "buttons" | "reply" | "title" | "text">> & {
      readonly title?: string | RegExp;
      readonly text?: string | RegExp;
      readonly buttons?: ReadonlyArray<string>;
      readonly reply?: string | null;
    })
  | "clear"
  | "clear guests"
  | "test";

/** Google and the sign-ins of phones, as far as `ForkPush` sees them. */
function makePhones() {
  const inbox = new Map<string, Array<PhoneMessage>>();
  /** What each phone got to show, the latest first. */
  const last = new Map<string, ReadonlyArray<ShownMessage>>();
  const signedOut = new Set<string>();
  const secrets = new Map<string, Uint8Array>();
  let google: "works" | "down" | "gone" = "works";
  let posted = 0;
  const session = (phone: string) => AuthSessionId.make(`session-${phone}`);
  const layer = Layer.mergeAll(
    Layer.succeed(ForkFirebase.ForkFirebase, {
      ready: Effect.succeed(true),
      send: Effect.fnUntraced(function* ({ token, data }) {
        if (google === "down") {
          return yield* new ForkFirebase.ForkFirebaseError({ problem: "Google is down." });
        }
        if (google === "gone") return "gone";
        const text = pushBox.open(PHONE_KEY, "to-phone", data.box ?? "");
        const message = decodeForPhone(text ?? "");
        inbox.set(token, [...(inbox.get(token) ?? []), message]);
        if (message.type === "show") last.set(token, [message, ...(last.get(token) ?? [])]);
        return "sent";
      }),
    }),
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("machine")),
    }),
    Layer.succeed(ServerSecretStore.ServerSecretStore, {
      get: (name) => Effect.sync(() => Option.fromUndefinedOr(secrets.get(name))),
      set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
      create: (name, value) => Effect.sync(() => void secrets.set(name, value)),
      getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
      remove: (name) => Effect.sync(() => void secrets.delete(name)),
    }),
    Layer.succeed(
      SessionStore.SessionStore,
      // The fork asks for no more than this.
      {
        listActive: () =>
          Effect.sync(() =>
            [...inbox.keys()]
              .filter((phone) => !signedOut.has(phone))
              .map((phone) => ({ sessionId: session(phone) })),
          ),
      } as unknown as SessionStore.SessionStore["Service"],
    ),
  );
  return {
    layer,
    session,
    signOut: (phone: string) => void signedOut.add(phone),
    setGoogle: (state: typeof google) => void (google = state),
    add: (phone: string) => void inbox.set(phone, inbox.get(phone) ?? []),
    /** What came since the last call. */
    read: (phone: string) => {
      const messages = inbox.get(phone) ?? [];
      inbox.set(phone, []);
      return messages;
    },
    shown: (phone: string, threadId: ThreadId, label: string | null) => {
      const own = (last.get(phone) ?? []).filter((message) => message.threadId === threadId);
      const newest = (about: ShownMessage["about"]) => own.find((shown) => shown.about === about);
      return [newest(undefined), newest("guests")].find((shown) =>
        label === null
          ? shown?.about === undefined
          : shown?.buttons.some((button) => button.label === label),
      );
    },
    box: (content: ForkPushPostContent, key = PHONE_KEY) =>
      pushBox.seal(key, "to-server", JSON.stringify(content)),
    nextId: () => `post-${(posted += 1)}`,
  };
}

/** The scheduled tasks of T3 Code, as far as `ForkTrash` sees them. */
export function makeSchedules() {
  const tasks = new Map<
    string,
    { readonly id: ScheduledTaskId; readonly threadId: ThreadId; enabled: boolean }
  >();
  const layer = Layer.succeed(
    ScheduledTasks.ScheduledTaskService,
    // The fork asks for no more than this.
    {
      list: () => Effect.sync(() => ({ tasks: [...tasks.values()] })),
      setEnabled: ({ id, enabled }: { readonly id: ScheduledTaskId; readonly enabled: boolean }) =>
        Effect.sync(() => {
          const task = tasks.get(id);
          if (task !== undefined) task.enabled = enabled;
        }),
    } as unknown as ScheduledTasks.ScheduledTaskService["Service"],
  );
  return {
    layer,
    add: (id: string, threadId: ThreadId, enabled: boolean) =>
      void tasks.set(id, { id: ScheduledTaskId.make(id), threadId, enabled }),
    active: () => [...tasks.values()].flatMap(({ id, enabled }) => (enabled ? [id] : [])),
  };
}

/** The parts of a wait that a story checks. `inMinutes` counts from the present. */
export type ExpectedWait = Partial<Omit<ForkWait, "threadId" | "goesOnAt">> & {
  readonly inMinutes: number | null;
};

const failed = (message: string) => new StepFailed({ message });

/** A guest writes through a link that needs the owner. */
export const guestWrites = (threadId: ThreadId, name: string, text: string): Steps =>
  Story.when({
    _tag: "CommandBuilder",
    label: `${name} writes ${summarize(text)}`,
    threadId,
    build: ({ nextCommandId }, id) =>
      Effect.succeed({
        type: "thread.guest-message.submit",
        commandId: nextCommandId("guest"),
        threadId: id,
        shareId: mailboxId(id),
        guestMessageId: GuestMessageId.make(`${name}: ${text}`),
        text,
        guest: { linkId: GuestShareId.make("link"), guestId: name, name },
      }),
  });

/** The links need a tunnel, which a story does not have. */
type Services = Exclude<ForkRuntime.ForkServices, ForkShares.ForkShares>;

export function makeForkStory(name: string) {
  let hasBackgroundWork = false;
  let newToken = Deferred.makeUnsafe<void>();
  const claude: StoryProviderConfig = {
    ...CLAUDE,
    hasPendingBackgroundWork: Effect.sync(() => hasBackgroundWork),
    retired: Effect.suspend(() => Deferred.await(newToken)),
  };
  let snapshots = Object.keys(ACCOUNTS).map((key) => snapshotOf(key as AccountName));
  const reports = Effect.runSync(PubSub.unbounded<ReadonlyArray<ServerProvider>>());
  const layerRegistry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.map(ProviderRegistry.ProviderRegistry, (empty) =>
      ProviderRegistry.ProviderRegistry.of({
        ...empty,
        getProviders: Effect.sync(() => snapshots),
        streamChanges: Stream.fromPubSub(reports),
      }),
    ),
  ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
  const report = (account: string, news: Partial<ServerProvider>) =>
    Effect.suspend(() => {
      snapshots = snapshots.map((snapshot) =>
        snapshot.instanceId === account ? { ...snapshot, ...news } : snapshot,
      );
      return Effect.asVoid(PubSub.publish(reports, snapshots));
    });

  const accepted = new Set<string>();
  /** The question that the server asks an account to learn its limits. */
  const answer = Effect.fnUntraced(function* ({ instanceId, usageLimits }: ServerProvider) {
    if (!accepted.has(instanceId)) return;
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    yield* report(instanceId, {
      usageLimits: { ...usageLimits, checkedAt, windows: [weekOf({ usedPercent: 10 })] },
    });
  });
  const layerInstances = Layer.effect(
    ProviderInstanceRegistry.ProviderInstanceRegistry,
    Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) =>
      ProviderInstanceRegistry.ProviderInstanceRegistry.of({
        ...empty,
        listInstances: Effect.sync(() =>
          snapshots.map((snapshot) => {
            const provider = {
              getSnapshot: Effect.succeed(snapshot),
              refreshUsage: () => answer(snapshot),
            };
            const instance = { instanceId: snapshot.instanceId, snapshot: provider };
            // The fork asks an instance for no more than this.
            return instance as unknown as ProviderInstance;
          }),
        ),
      }),
    ),
  ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));
  const layerSettings = ServerSettings.layerTest({
    providerInstances: Object.fromEntries(
      snapshots.map(({ instanceId, driver }) => [instanceId, { driver, enabled: true }]),
    ),
  });

  const followUp = Effect.runSync(ForkFollowUp.make);
  const phones = makePhones();
  const schedules = makeSchedules();

  let services: Context.Context<Services> | undefined;
  let stop: Effect.Effect<void> = Effect.void;
  let start: Effect.Effect<void> = Effect.void;
  const use = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E, Services>) =>
    Effect.suspend(() =>
      services === undefined
        ? Effect.fail(failed("The fork's services do not run."))
        : effect.pipe(
            Effect.provideContext(services),
            Effect.mapError(({ message }) => failed(message)),
          ),
    );

  /** What a device hears that was away since the first text. */
  const textOf = (threadId: ThreadId, kind: ForkTextKind) =>
    use(
      ForkTexts.ForkTexts.use(({ changes }) => Stream.runHead(changes("1970-01-01T00:00:00.000Z"))),
    ).pipe(
      Effect.map((texts) =>
        Option.getOrElse(texts, () => []).find(
          (text) => text.threadId === threadId && text.kind === kind,
        ),
      ),
    );

  type OnThread = (threadId: ThreadId, turn?: number) => Effect.Effect<void, StepFailed>;
  let waitedFor: OnThread = () => Effect.fail(failed("The server does not run."));
  let takenOver: OnThread = waitedFor;
  let forceStopped: OnThread = waitedFor;
  const heard = new Map<ThreadId, string | undefined>();
  /** What the owner heard about each thread that they deleted. */
  const deletions = new Map<ThreadId, "kept" | "refused" | "no answer">();
  let inBackground: (work: Effect.Effect<void>) => Effect.Effect<void> = () => Effect.void;

  const beside = Effect.fnUntraced(function* (server: StoryServer) {
    const outer = yield* Effect.scope;
    inBackground = (work) => Effect.asVoid(Effect.forkIn(work, outer));
    waitedFor = Effect.fnUntraced(
      function* (threadId, turn) {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const shell = yield* threads.getThreadShell(threadId);
        if (shell === null) return yield* failed(`${threadId} does not exist`);
        const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
        const named = runs.find(({ ordinal }) => ordinal === turn);
        yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId,
            timeoutMs: 24 * HOUR_MS,
            ...(named === undefined ? {} : { runId: named.id }),
          })
          .pipe(
            Effect.tap(({ run }) => Effect.sync(() => heard.set(threadId, run?.status))),
            Effect.forkIn(outer),
          );
      },
      Effect.mapError(({ message }) => failed(message)),
      Effect.provideContext(server),
    );
    takenOver = Effect.fnUntraced(
      function* (threadId) {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const { thread } = yield* projections.getThreadRecords(threadId, []);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`taken-over:${threadId}`),
              type: "thread.metadata-updated",
              threadId,
              providerInstanceId: thread.providerInstanceId,
              occurredAt: yield* DateTime.now,
              payload: { ...thread, historyOrigin: "v1_import" },
            },
          ],
        });
      },
      Effect.mapError(({ message }) => failed(message)),
      Effect.provideContext(server),
    );
    forceStopped = (threadId) =>
      ThreadManagement.ThreadManagementService.use((threads) =>
        threads.forceStopThread({ threadId }),
      ).pipe(
        Effect.asVoid,
        Effect.mapError(({ message }) => failed(message)),
        Effect.provideContext(server),
      );
    const context = yield* Effect.context<never>();
    const database = yield* Layer.build(ForkDatabase.layerMemory).pipe(Effect.orDie);
    const layer = Layer.mergeAll(ForkPush.layer, ForkTrash.layer, ForkCommandStops.layer).pipe(
      Layer.provideMerge(ForkRuntime.layerServices),
      Layer.provide(
        Layer.mergeAll(
          phones.layer,
          schedules.layer,
          layerRegistry,
          layerInstances,
          layerSettings,
          Layer.succeed(ForkFollowUp.ForkFollowUp, followUp),
          Layer.succeedContext(database),
        ),
      ),
      Layer.provide(Layer.succeedContext(server)),
    );
    start = Effect.gen(function* () {
      const scope = yield* Scope.fork(outer);
      stop = Scope.close(scope, Exit.void);
      services = yield* Layer.buildWithScope(layer, scope);
    }).pipe(Effect.orDie, Effect.provideContext(context));
    yield* start;
  });

  const post = (deviceId: string, content: ForkPushPostContent, key?: string) =>
    use(
      ForkPush.ForkPush.use(({ receive }) => receive({ deviceId, box: phones.box(content, key) })),
    );

  const present = use(
    ForkWaits.ForkWaits.use(({ changes }) => Stream.runHead(changes)).pipe(
      Effect.map(Option.getOrElse((): ReadonlyArray<ForkWait> => [])),
    ),
  );
  const findWait = Effect.fnUntraced(function* (threadId: ThreadId) {
    const all = yield* present;
    const own = all.filter((wait) => wait.threadId === threadId);
    // Only the runner knows the id of a delegated thread, so its wait is the one that is there.
    const waits = own.length === 0 ? all : own;
    if (waits.length !== 1) return yield* failed(`${waits.length} waits of ${threadId}`);
    return waits[0]!;
  });

  const run = Story.make({
    name,
    defaultModel: selectionOf("first"),
    providers: { ...ACCOUNTS, first: claude, second: claude },
    beside,
  });
  const story = (...steps: ReadonlyArray<Steps>) =>
    Effect.provideService(run(...steps), ForkFollowUp.ForkFollowUp, followUp);

  return {
    story: Object.assign(story, { providers: run.providers }),
    /** Something runs that the thread does not show, such as a timer of the agent. */
    hiddenWork: (): Steps =>
      Story.run(
        "hidden work in the background",
        Effect.sync(() => {
          hasBackgroundWork = true;
        }),
      ),
    /** The thread shows a conversation that an agent had elsewhere. */
    tookOver: (threadId: ThreadId): Steps =>
      Story.run(
        `${threadId} has an old conversation`,
        Effect.suspend(() => takenOver(threadId)),
      ),
    /** T3 Code ends all sessions of the Claude accounts, and opens new ones with the new tokens. */
    getsNewTokens: (): Steps =>
      Story.run(
        "the Claude accounts get new tokens",
        Effect.suspend(() => {
          hasBackgroundWork = false;
          const old = newToken;
          newToken = Deferred.makeUnsafe<void>();
          return Effect.asVoid(Deferred.succeed(old, undefined));
        }),
      ),
    /** The commands in the background of the thread from now on, and its agent's timers. */
    background: (threadId: ThreadId, ...tasks: ReadonlyArray<BackgroundTask>): Steps => [
      Story.run(
        `${tasks.length} tasks in the background`,
        Effect.sync(() => {
          hasBackgroundWork = tasks.length > 0;
        }),
      ),
      Story.emit(Provider.backgroundTasks(threadId, tasksOf(tasks))),
    ],
    /**
     * The owner ends one background command. The agent answers at once, or for "slow…" after 30 s.
     * A delegated thread has its id only once the story runs.
     */
    stopsCommand: (thread: ThreadId | (() => ThreadId), taskId: string): Steps =>
      Story.run(
        `the owner stops ${taskId}`,
        use(
          ForkCommandStops.ForkCommandStops.use(({ stop }) =>
            Effect.forkDetach(
              stop({ threadId: typeof thread === "string" ? thread : thread(), taskId }),
            ),
          ),
        ),
      ),
    /** "Force stop". The story says what the kill does, with an `AgentScope` of its own. */
    forceStops: (threadId: ThreadId): Steps =>
      Story.run(
        `the owner ends the agent of ${threadId} by force`,
        Effect.suspend(() => forceStopped(threadId)),
      ),
    /** Another agent waits for the end of the thread from now on, or for one of its turns. */
    waitFor: (threadId: ThreadId, turn?: number): Steps =>
      Story.run(
        `an agent waits for ${threadId}`,
        Effect.suspend(() => waitedFor(threadId, turn)),
      ),
    /** What that agent heard. Undefined: it still waits. */
    hears: (threadId: ThreadId, expected: string | undefined): Steps =>
      Story.run(
        `the agent that waits for ${threadId} hears ${expected}`,
        Effect.suspend(() =>
          heard.get(threadId) === expected
            ? Effect.void
            : Effect.fail(failed(`It heard ${heard.get(threadId)}`)),
        ),
      ),
    /** Lets time pass, and then lets the services finish what became due. */
    pass: (duration: Duration.Input): Steps => [Story.advance(duration), Story.advance("1 second")],
    /** The server's own services end and start again, with the same stored data. */
    restart: (meanwhile: Steps = []): Steps => [
      Story.run(
        "the fork's services stop",
        Effect.suspend(() => stop),
      ),
      ...[meanwhile].flat(),
      Story.run(
        "the fork's services start",
        Effect.suspend(() => start),
      ),
      Story.advance("1 second"),
    ],
    waits: (threadId: ThreadId, ...expected: ReadonlyArray<ExpectedWait>): Steps =>
      Story.run(
        `${threadId} waits [${expected.map(({ reason }) => reason).join(", ")}]`,
        Effect.gen(function* () {
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const actual = (yield* present)
            .filter((wait) => wait.threadId === threadId)
            .map((wait) => ({
              ...wait,
              inMinutes:
                wait.goesOnAt === null
                  ? null
                  : Math.round((Date.parse(wait.goesOnAt) - now) / 6_000) / 10,
            }));
          if (partial(expected, actual)) return;
          return yield* new StepFailed({
            message: `${threadId} waits for something else`,
            expected: Formatter.format(expected),
            actual: Formatter.format(actual),
          });
        }),
      ),
    /** On the only wait of the thread, unless `named` says which one. */
    act: (threadId: ThreadId, action: ForkWaitActInput["action"], named?: string): Steps =>
      Story.run(
        `${action.type} on ${named ?? `the wait of ${threadId}`}`,
        Effect.gen(function* () {
          const waitId = named ?? (yield* findWait(threadId)).id;
          yield* use(ForkWaits.ForkWaits.use(({ act }) => act({ waitId, action })));
        }),
      ),
    settings: (patch: ForkSettingsPatch): Steps =>
      Story.run(
        `settings ${summarize(patch)}`,
        Effect.asVoid(use(ForkSettings.ForkSettings.use(({ update }) => update(patch)))),
      ),
    rule: (threadId: ThreadId, patch: Omit<ForkThreadRulePatch, "threadIds">): Steps =>
      Story.run(
        `rule ${summarize(patch)}`,
        use(
          ForkThreadRules.ForkThreadRules.use(({ update }) =>
            update({ threadIds: [threadId], ...patch }),
          ),
        ),
      ),
    move: (
      threadId: ThreadId,
      to: ForkThreadsMoveInput["to"],
      expected: { readonly withoutModel: ReadonlyArray<ThreadId> } = { withoutModel: [] },
    ): Steps =>
      Story.run(
        `move to ${summarize(to)}`,
        Effect.gen(function* () {
          const result = yield* use(
            ForkWaits.ForkWaits.use(({ move }) => move({ threadIds: [threadId], to })),
          );
          if (partial(expected, result)) return;
          return yield* failed(`The move says ${Formatter.format(result)}`);
        }),
      ),
    moveAll: (from: AccountName, to: ForkThreadsMoveInput["to"]): Steps =>
      Story.run(
        `move all threads of ${from} to ${summarize(to)}`,
        Effect.asVoid(
          use(
            ForkWaits.ForkWaits.use(({ move }) =>
              move({ threadIds: [], from: selectionOf(from).instanceId, to }),
            ),
          ),
        ),
      ),
    /** A phone asks for notifications. */
    phone: (name: string, options: { readonly finished?: boolean } = {}): Steps =>
      Story.run(
        `${name} registers`,
        Effect.gen(function* () {
          phones.add(name);
          const phone = { deviceId: name, token: name, key: PHONE_KEY, timeZone: "UTC" };
          const settings = { finished: options.finished ?? true, hour12: false };
          const { ready } = yield* use(
            ForkPush.ForkPush.use(({ register }) =>
              register(phones.session(name), { ...phone, ...settings }),
            ),
          );
          if (!ready) return yield* failed("The server cannot send");
        }),
      ),
    signsOut: (name: string): Steps =>
      Story.run(
        `${name} is signed out`,
        Effect.sync(() => phones.signOut(name)),
      ),
    google: (state: "works" | "down" | "gone"): Steps =>
      Story.run(
        `Google: ${state}`,
        Effect.sync(() => phones.setGoogle(state)),
      ),
    /** Everything that the phone got since the last look. */
    gets: (name: string, ...expected: ReadonlyArray<ExpectedMessage>): Steps =>
      Story.run(
        `${name} gets ${expected.length} messages`,
        Effect.gen(function* () {
          const actual = phones.read(name).map((message) =>
            message.type === "show"
              ? {
                  ...message,
                  buttons: message.buttons.map(({ label, needsUnlock }) =>
                    needsUnlock === true ? `${label} (unlocked)` : label,
                  ),
                  reply: message.reply?.label ?? null,
                }
              : message.type === "clear" && message.about === "guests"
                ? "clear guests"
                : message.type,
          );
          if (partial(expected, actual)) return;
          return yield* new StepFailed({
            message: `${name} got something else`,
            expected: Formatter.format(expected),
            actual: Formatter.format(actual),
          });
        }),
      ),
    /** The phone's app does something by itself. */
    posts: (name: string, content: ForkPushPostContent): Steps =>
      Story.run(
        `${name} posts ${content.type}`,
        Effect.gen(function* () {
          const result = yield* post(name, content);
          if (result?.refusal !== null) {
            return yield* failed(`The server says ${Formatter.format(result)}`);
          }
        }),
      ),
    /** The owner taps a button of the thread's last notification, or types a text into it. */
    answers: (
      name: string,
      threadId: ThreadId,
      what: { readonly tap: string } | { readonly text: string },
      expected: {
        readonly refusal?: string | RegExp | null;
        readonly key?: string;
        /** The phone got no reply, and posts the same again. */
        readonly twice?: boolean;
      } = {},
    ): Steps =>
      Story.run(
        `${name} answers ${summarize(what)}`,
        Effect.gen(function* () {
          const shown = phones.shown(name, threadId, "tap" in what ? what.tap : null);
          if (shown === undefined) return yield* failed(`${name} shows no such thing`);
          const action: ForkPushAction | undefined =
            "text" in what
              ? { type: "write", text: what.text }
              : shown.buttons.find(({ label }) => label === what.tap)?.action;
          if (action === undefined) return yield* failed(`There is no such button`);
          const { alertId } = shown;
          const content = { type: "act", id: phones.nextId(), threadId, alertId, action } as const;
          const { refusal = null, key, twice = false } = expected;
          for (const _ of twice ? [1, 2] : [1]) {
            const result = yield* post(name, content, key);
            const isExpected = key === undefined ? partial({ refusal }, result) : result === null;
            if (!isExpected) return yield* failed(`The server says ${Formatter.format(result)}`);
          }
        }),
      ),
    /** The owner deletes the thread. The answer can take a while, see `hearsOf`. */
    deletes: (threadId: ThreadId): Steps =>
      Story.run(
        `the owner deletes ${threadId}`,
        Effect.suspend(() => {
          deletions.set(threadId, "no answer");
          return inBackground(
            use(ForkTrash.ForkTrash.use(({ keep }) => keep(threadId))).pipe(
              Effect.map((isKept) => void deletions.set(threadId, isKept ? "kept" : "refused")),
              Effect.orDie,
            ),
          );
        }),
      ),
    /** Refused: T3 Code has to delete it, and for good. */
    hearsOf: (threadId: ThreadId, expected: "kept" | "refused" | "no answer"): Steps =>
      Story.run(
        `the owner hears of ${threadId}: ${expected}`,
        Effect.suspend(() =>
          deletions.get(threadId) === expected
            ? Effect.void
            : Effect.fail(failed(`They heard: ${deletions.get(threadId)}`)),
        ),
      ),
    restores: (...threadIds: ReadonlyArray<ThreadId>): Steps =>
      Story.run(
        `the owner restores ${threadIds.join(", ")}`,
        use(ForkTrash.ForkTrash.use(({ restore }) => restore(threadIds))),
      ),
    cannotRestore: (threadIds: ReadonlyArray<ThreadId>, refusal: RegExp): Steps =>
      Story.run(
        `the owner cannot restore ${threadIds.join(", ")}`,
        use(ForkTrash.ForkTrash.use(({ restore }) => restore(threadIds))).pipe(
          Effect.match({
            onSuccess: () => "It worked",
            onFailure: ({ message }) => message,
          }),
          Effect.flatMap((heard) =>
            refusal.test(heard) ? Effect.void : Effect.fail(failed(`They hear: ${heard}`)),
          ),
        ),
      ),
    deletesForGood: (...threadIds: ReadonlyArray<ThreadId>): Steps =>
      Story.run(
        `the owner deletes ${threadIds.join(", ")} for good`,
        use(ForkTrash.ForkTrash.use(({ deleteNow }) => deleteNow(threadIds))),
      ),
    recentlyDeleted: (...expected: ReadonlyArray<ThreadId>): Steps =>
      Story.run(
        `Recently deleted: [${expected.join(", ")}]`,
        Effect.gen(function* () {
          const deletedIds = [
            ...(yield* use(ForkTrash.ForkTrash.use((trash) => trash.deletedIds))),
          ];
          if (partial(expected, deletedIds)) return;
          return yield* failed(`There are ${Formatter.format(deletedIds)}`);
        }),
      ),
    writes: (threadId: ThreadId, kind: ForkTextKind, text: string): Steps =>
      Story.run(
        `the owner writes ${summarize(text)}`,
        Effect.gen(function* () {
          const over = (yield* textOf(threadId, kind))?.at ?? null;
          yield* use(ForkTexts.ForkTexts.use((it) => it.write({ threadId, kind, text, over })));
        }),
      ),
    /** Also a device that still has an older text has to hear of this one. */
    reads: (threadId: ThreadId, kind: ForkTextKind, expected: string): Steps =>
      Story.run(
        `the ${kind} of ${threadId} says ${summarize(expected)}`,
        Effect.gen(function* () {
          const text = (yield* textOf(threadId, kind))?.text;
          if (text !== expected) return yield* failed(`It says ${Formatter.format(text)}`);
        }),
      ),
    /** T3 Code runs something in the thread at set times. */
    scheduled: (threadId: ThreadId, id: string, options = { enabled: true }): Steps =>
      Story.run(
        `${id} is scheduled in ${threadId}`,
        Effect.sync(() => schedules.add(id, threadId, options.enabled)),
      ),
    active: (...expected: ReadonlyArray<string>): Steps =>
      Story.run(
        `[${expected.join(", ")}] would still run`,
        Effect.suspend(() =>
          partial(expected, schedules.active())
            ? Effect.void
            : Effect.fail(failed(`It is ${Formatter.format(schedules.active())}`)),
        ),
      ),
    /** The provider list has news about an account. */
    reports: (account: AccountName, news: Partial<ServerProvider>): Steps =>
      Story.run(`${account} reports ${Object.keys(news).join(", ")}`, report(account, news)),
    /** The provider accepts the account's sign-in from now on. */
    accepts: (account: AccountName): Steps =>
      Story.run(
        `${account} is accepted`,
        Effect.sync(() => void accepted.add(account)),
      ),
  };
}
