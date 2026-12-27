/** Runs the fork's services beside a story's server, with accounts that the story controls. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkThreadRulePatch, ForkThreadsMoveInput } from "@t3tools/contracts/fork/accounts";
import type { ForkSettingsPatch } from "@t3tools/contracts/fork/settings";
import type { ForkWait, ForkWaitActInput } from "@t3tools/contracts/fork/waits";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Formatter from "effect/Formatter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ForkDatabase from "../src/fork/ForkDatabase.ts";
import * as ForkFollowUp from "../src/fork/ForkFollowUp.ts";
import * as ForkRuntime from "../src/fork/ForkRuntime.ts";
import * as ForkSettings from "../src/fork/ForkSettings.ts";
import * as ForkThreadRules from "../src/fork/ForkThreadRules.ts";
import * as ForkWaits from "../src/fork/ForkWaits.ts";
import { ClaudeProviderCapabilities } from "../src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as ThreadManagement from "../src/orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../src/provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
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
};
const CODEX: StoryProviderConfig = { driver: "codex", continuationKey: "codex" };

const ACCOUNTS = { first: CLAUDE, second: CLAUDE, codex: CODEX } as const;
type AccountName = keyof typeof ACCOUNTS;

export const selectionOf = (name: AccountName) => ({
  instanceId: ProviderInstanceId.make(name),
  model: MODEL,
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
  models: (name === "codex" ? [MODEL] : [MODEL, CLAUDE_MODEL]).map((slug) => ({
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
export function asks(threadId: ThreadId, id: string): Steps {
  const question = { id: "q", header: "Clean up", question: "Delete these?", options: [] };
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

/** The parts of a wait that a story checks. `inMinutes` counts from the present. */
export type ExpectedWait = Partial<Omit<ForkWait, "threadId" | "goesOnAt">> & {
  readonly inMinutes: number | null;
};

const failed = (message: string) => new StepFailed({ message });

export function makeForkStory(name: string) {
  let hasBackgroundWork = false;
  const claude: StoryProviderConfig = {
    ...CLAUDE,
    hasPendingBackgroundWork: Effect.sync(() => hasBackgroundWork),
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

  let services: Context.Context<ForkRuntime.ForkServices> | undefined;
  let stop: Effect.Effect<void> = Effect.void;
  let start: Effect.Effect<void> = Effect.void;
  const use = <A, E extends { readonly message: string }>(
    effect: Effect.Effect<A, E, ForkRuntime.ForkServices>,
  ) =>
    Effect.suspend(() =>
      services === undefined
        ? Effect.fail(failed("The fork's services do not run."))
        : effect.pipe(
            Effect.provideContext(services),
            Effect.mapError(({ message }) => failed(message)),
          ),
    );

  let waitedFor: (threadId: ThreadId) => Effect.Effect<void, StepFailed> = () =>
    Effect.fail(failed("The server does not run."));
  const heard = new Map<ThreadId, string | undefined>();

  const beside = Effect.fnUntraced(function* (server: StoryServer) {
    const outer = yield* Effect.scope;
    waitedFor = Effect.fnUntraced(
      function* (threadId) {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const shell = yield* threads.getThreadShell(threadId);
        if (shell === null) return yield* failed(`${threadId} does not exist`);
        yield* threads
          .waitForThread({ projectId: shell.projectId, threadId, timeoutMs: 24 * HOUR_MS })
          .pipe(
            Effect.tap(({ run }) => Effect.sync(() => heard.set(threadId, run?.status))),
            Effect.forkIn(outer),
          );
      },
      Effect.mapError(({ message }) => failed(message)),
      Effect.provideContext(server),
    );
    const context = yield* Effect.context<never>();
    const database = yield* Layer.build(ForkDatabase.layerMemory).pipe(Effect.orDie);
    const layer = ForkRuntime.layerServices.pipe(
      Layer.provide(
        Layer.mergeAll(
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
    /** What runs in the background of the thread from now on. */
    background: (threadId: ThreadId, ...commands: ReadonlyArray<string>): Steps => [
      Story.run(
        `${commands.length} commands in the background`,
        Effect.sync(() => {
          hasBackgroundWork = commands.length > 0;
        }),
      ),
      Story.emit(
        Provider.backgroundTasks(
          threadId,
          commands.map((description, index) => ({
            taskId: `task-${index}`,
            kind: "command" as const,
            description,
          })),
        ),
      ),
    ],
    /** Another agent waits for the end of the thread from now on. */
    waitFor: (threadId: ThreadId): Steps =>
      Story.run(
        `an agent waits for ${threadId}`,
        Effect.suspend(() => waitedFor(threadId)),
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
    act: (threadId: ThreadId, action: ForkWaitActInput["action"]): Steps =>
      Story.run(
        `${action.type} on the wait of ${threadId}`,
        Effect.gen(function* () {
          const { id } = yield* findWait(threadId);
          yield* use(ForkWaits.ForkWaits.use(({ act }) => act({ waitId: id, action })));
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
