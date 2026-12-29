import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ForkCommandStops from "../src/fork/ForkCommandStops.ts";
import * as ForkFollowUp from "../src/fork/ForkFollowUp.ts";
import {
  goesOn,
  HOUR_MS,
  makeForkStory,
  MODEL,
  opens,
  resumesOn,
  SCHEDULED_JOB,
  selectionOf,
  usedUp,
  weekOf,
  works,
} from "../testkit/ForkKit.ts";
import { StepFailed } from "../testkit/story/Report.ts";
import { Provider, type Steps, Story, type StoryServer, Thread } from "../testkit/story/Story.ts";

const instancesOf = (thread: ThreadId, expected: ReadonlyArray<string>): Steps =>
  Story.projection(thread, ({ runs }) =>
    assert.deepEqual(
      runs.map((run) => run.providerInstanceId),
      expected,
    ),
  );

describe("Fork: threads that stopped go on by themselves", () => {
  it.effect("moves along the accounts, and waits for the first reset while all are used up", () => {
    const { story, pass, waits } = makeForkStory("go-on-journey");
    const { first, second } = story.providers;
    const t = Thread.ref("journey");
    return story(
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      waits(t, {
        reason: "accountUsedUp",
        inMinutes: 10,
        step: { type: "goOn", selection: selectionOf("second") },
      }),
      pass("9 minutes"),
      Story.runs(t, ["failed"]),
      pass("1 minute"),
      resumesOn(t, second),
      pass("1 second"),
      waits(t),

      // The second one is used up for longer, so the first one has room first.
      pass("1 hour"),
      usedUp(t, 5 * HOUR_MS),
      pass("1 second"),
      waits(t, {
        reason: "accountUsedUp",
        inMinutes: 110.4,
        step: { type: "goOn", selection: selectionOf("first") },
      }),
      pass("108 minutes"),
      Story.runs(t, ["failed", "failed"]),
      pass("3 minutes"),
      resumesOn(t, first),
      Story.emit(Provider.turnCompleted(t)),
      pass("6 hours"),
      waits(t),
      Story.runs(t, ["failed", "failed", "completed"]),
      instancesOf(t, ["first", "second", "first"]),
      Story.projection(t, ({ thread }) => assert.equal(thread.modelSelection.instanceId, "first")),
    );
  });

  it.effect("goes on once, also when the server restarts in between", () => {
    const { story, pass, restart, waits } = makeForkStory("go-on-once");
    const { second } = story.providers;
    const t = Thread.ref("once");
    return story(
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("5 minutes"),
      restart(Story.reconcile("startup")),
      waits(t, { reason: "accountUsedUp", inMinutes: 5 }),
      pass("5 minutes"),

      // The server dies before the account took the turn, so the thread is still owed one.
      Story.call(second.resumeThread, { threadId: t }),
      restart(Story.reconcile("startup", { abortInFlightCalls: true })),
      pass("1 minute"),
      Story.runs(t, ["failed", "cancelled", "starting"]),
      resumesOn(t, second),
      Story.emit(Provider.turnCompleted(t)),
      pass("4 hours"),
      Story.runs(t, ["failed", "cancelled", "completed"]),
    );
  });

  it.effect("tries an account again that named no reset", () => {
    const { story, pass, rule, waits } = makeForkStory("go-on-no-reset");
    const { first } = story.providers;
    const t = Thread.ref("no-reset");
    return story(
      works(t),
      rule(t, { pinned: true }),
      // It reports room, so the refusal can be a busy moment.
      usedUp(t),
      pass("1 second"),
      waits(t, { reason: "temporaryError", inMinutes: 0.5, attempt: 1 }),
      pass("30 seconds"),
      goesOn(t, first),
      usedUp(t),
      pass("1 minute"),
      goesOn(t, first),
      usedUp(t),
      pass("1 second"),
      waits(t, { reason: "accountUsedUp", inMinutes: 15.5 }),
      pass("15 minutes"),
      pass("30 seconds"),
      resumesOn(t, first),
      usedUp(t),
      pass("1 second"),
      waits(t, { reason: "accountUsedUp", inMinutes: 30.5 }),
    );
  });

  it.effect("takes the queued messages along", () => {
    const { story, pass } = makeForkStory("go-on-queue");
    const { second } = story.providers;
    const t = Thread.ref("queue");
    const queue = (text: string) =>
      Story.when(Thread.queue(t, text, { modelSelection: selectionOf("first") }));
    return story(
      works(t),
      queue("next one"),
      queue("last one"),
      usedUp(t, 3 * HOUR_MS),
      pass("10 minutes"),
      resumesOn(t, second),
      pass("1 second"),
      Story.runs(t, ["failed", "queued", "queued", "running"]),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, "next one", { provider: second }),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, "last one", { provider: second }),
      Story.emit(Provider.turnCompleted(t)),
      pass("4 hours"),
      Story.runs(t, ["failed", "completed", "completed", "completed"]),
    );
  });

  it.effect.each([
    ["stopped", (t: ThreadId) => Thread.stop(t)],
    ["archived", (t: ThreadId) => Thread.archive(t)],
    ["settled", (t: ThreadId) => Thread.settle(t)],
    ["deleted", (t: ThreadId) => Thread.delete(t)],
  ] as const)("leaves a thread alone that the owner %s", ([state, command]) => {
    const { story, pass, waits } = makeForkStory(`go-on-not-${state}`);
    const t = Thread.ref(state);
    return story(
      works(t),
      usedUp(t, HOUR_MS),
      pass("1 minute"),
      Story.when(command(t)),
      pass("1 second"),
      waits(t),
      pass("5 hours"),
    );
  });

  it.effect("leaves a thread alone that the owner stopped while it ran", () => {
    const { story, pass, waits } = makeForkStory("go-on-not-interrupted");
    const t = Thread.ref("interrupted");
    return story(
      works(t),
      Story.when(Thread.queue(t, "later")),
      Story.when(Thread.interrupt(t, { holdQueue: true })),
      Story.turnInterrupts(t),
      pass("5 hours"),
      waits(t),
      Story.runs(t, ["interrupted", "queued:held"]),
    );
  });

  it.effect("lets the other threads of an account follow at once", () => {
    const { story, pass, waits } = makeForkStory("go-on-follow");
    const { second } = story.providers;
    const [a, b, c] = [Thread.ref("a"), Thread.ref("b"), Thread.ref("c")];
    return story(
      works(a, "work a"),
      works(b, "work b"),
      works(c, "work c"),
      usedUp(a, 3 * HOUR_MS),
      pass("8 minutes"),
      usedUp(b, 3 * HOUR_MS),
      pass("1 second"),
      waits(b, { reason: "accountUsedUp", inMinutes: 10 }),
      pass("2 minutes"),
      resumesOn(a, second),
      resumesOn(b, second),
      usedUp(c, 3 * HOUR_MS),
      pass("1 second"),
      resumesOn(c, second),
    );
  });

  it.effect("changes the account of a new thread at once, and asks for an old conversation", () => {
    const { story, pass, tookOver, waits } = makeForkStory("go-on-first-message");
    const { first, second } = story.providers;
    const [old, fresh] = [Thread.ref("old"), Thread.ref("fresh")];
    const refused = (t: ThreadId): ReadonlyArray<Steps> => [
      Story.when(Thread.send(t, "the next step")),
      Story.turnStarts(t, "the next step", { provider: first }),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
    ];
    return story(
      Story.when(Thread.create(old)),
      tookOver(old),
      ...refused(old),
      waits(old, { reason: "accountUsedUp", inMinutes: 10 }),
      Story.when(Thread.create(fresh)),
      ...refused(fresh),
      resumesOn(fresh, second),
      Story.runs(old, ["failed"]),
    );
  });

  it.effect("holds a wait, and goes on when the owner says so", () => {
    const { story, pass, act, waits } = makeForkStory("go-on-hold");
    const { second } = story.providers;
    const t = Thread.ref("hold");
    return story(
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      act(t, { type: "hold" }),
      waits(t, { reason: "accountUsedUp", inMinutes: 180.5, held: true }),
      pass("1 hour"),
      Story.runs(t, ["failed"]),
      act(t, { type: "goOnNow" }),
      resumesOn(t, second),
      Story.runs(t, ["failed", "running"]),
    );
  });

  it.effect("counts a message that is refused as well as part of the same stop", () => {
    const { story, pass, act, waits } = makeForkStory("go-on-refused-message");
    const { first, second } = story.providers;
    const t = Thread.ref("refused-message");
    return story(
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("6 minutes"),
      Story.when(Thread.send(t, "also this")),
      opens(t, first),
      Story.turnStarts(t, "also this", { provider: first }),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      waits(t, { reason: "accountUsedUp", inMinutes: 4 }),
      act(t, { type: "hold" }),
      Story.when(Thread.send(t, "and that")),
      Story.turnStarts(t, "and that", { provider: first }),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      waits(t, { reason: "accountUsedUp", inMinutes: 180.5, held: true }),
      pass("10 minutes"),
      act(t, { type: "release" }),
      Story.advance("1 second"),
      resumesOn(t, second),
      Story.runs(t, ["failed", "failed", "failed", "running"]),
    );
  });

  it.effect("leaves an account that refuses its sign-in, unless it gets one that works", () => {
    const { story, pass, reports, waits } = makeForkStory("go-on-signed-out");
    const { first, second } = story.providers;
    const t = Thread.ref("signed-out");
    const signedInWith = (credentialFingerprint: string) =>
      reports("first", {
        usageLimits: { checkedAt: "1970-01-01T00:00:00.000Z", windows: [], credentialFingerprint },
      });
    const refused = Story.emit(
      Provider.turnFailed(t, { message: "Invalid token", code: "api_error_401" }),
    );
    return story(
      signedInWith("old"),
      works(t),
      refused,
      pass("1 second"),
      waits(t, { reason: "accountSignedOut", inMinutes: 10 }),
      pass("5 minutes"),
      signedInWith("new"),
      pass("1 second"),
      resumesOn(t, first),
      refused,
      pass("1 second"),
      waits(t, { reason: "accountSignedOut", inMinutes: 4.9 }),
      pass("5 minutes"),
      resumesOn(t, second),
    );
  });

  it.effect("goes on after an outage in which every sign-in was refused", () => {
    const { story, pass, accepts, reports, waits } = makeForkStory("go-on-outage");
    const { second } = story.providers;
    const t = Thread.ref("outage");
    const refused = Story.emit(
      Provider.turnFailed(t, { message: "Invalid token", code: "api_error_401" }),
    );
    const checkedAt = "1970-01-01T00:00:00.000Z";
    return story(
      reports("first", { usageLimits: { checkedAt, windows: [], credentialFingerprint: "a" } }),
      reports("second", { usageLimits: { checkedAt, windows: [], credentialFingerprint: "b" } }),
      works(t),
      refused,
      pass("10 minutes"),
      resumesOn(t, second),
      refused,
      pass("20 minutes"),
      waits(t, { reason: "accountSignedOut", inMinutes: null }),
      accepts("second"),
      pass("15 minutes"),
      resumesOn(t, second),
      Story.runs(t, ["failed", "failed", "running"]),
    );
  });

  it.effect("goes on when a limit is reset before its time", () => {
    const { story, pass, reports, rule, waits } = makeForkStory("go-on-early-reset");
    const { first } = story.providers;
    const t = Thread.ref("early-reset");
    const week = (usedPercent: number) =>
      reports("first", {
        usageLimits: {
          checkedAt: "1970-01-01T00:00:00.000Z",
          windows: [weekOf({ usedPercent, resetsAt: "1970-01-03T00:00:00.000Z" })],
        },
      });
    return story(
      rule(t, { pinned: true }),
      works(t),
      week(100),
      usedUp(t, 47 * HOUR_MS),
      pass("1 hour"),
      waits(t, {
        reason: "accountUsedUp",
        inMinutes: 2818.5,
        step: { type: "goOn", selection: selectionOf("first") },
      }),
      Story.runs(t, ["failed"]),
      week(2),
      pass("1 second"),
      resumesOn(t, first),
      Story.runs(t, ["failed", "running"]),
    );
  });

  it.effect("goes on with another provider when all accounts are used up", () => {
    const { story, pass, settings, waits } = makeForkStory("go-on-stand-in");
    const { codex, second } = story.providers;
    const t = Thread.ref("stand-in");
    const standIn = { driver: ProviderDriverKind.make("codex"), model: MODEL };
    return story(
      settings({
        waits: { accountUsedUp: 0 },
        accounts: {
          [ProviderDriverKind.make("claudeAgent")]: { whenAllUsedUp: { type: "goOn", standIn } },
        },
      }),
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      resumesOn(t, second),
      usedUp(t, 5 * HOUR_MS),
      pass("1 second"),
      Story.turnStarts(t, /long work/, { provider: codex }),
      Story.emit(Provider.turnCompleted(t)),
      pass("6 hours"),
      waits(t),
      instancesOf(t, ["first", "second", "codex"]),
    );
  });

  it.effect("tries again after errors that pass, and stops at those that do not", () => {
    const { story, pass, waits } = makeForkStory("go-on-errors");
    const { first } = story.providers;
    const t = Thread.ref("errors");
    const overloaded = Story.emit(
      Provider.turnFailed(t, { message: "Overloaded", code: "api_error_529" }),
    );
    return story(
      works(t),
      overloaded,
      pass("30 seconds"),
      goesOn(t, first),
      overloaded,
      pass("1 second"),
      waits(t, { reason: "temporaryError", inMinutes: 1, attempt: 2 }),
      pass("1 minute"),
      goesOn(t, first),
      Story.emit(
        Provider.turnFailed(t, { message: "Prompt is too long", code: "prompt_too_long" }),
      ),
      pass("1 hour"),
      waits(t),
      Story.runs(t, ["failed", "failed", "failed"]),
    );
  });

  it.effect(
    "asks an agent that cannot resume, and gives up on a service that refuses its key",
    () => {
      const { story, pass, reports, waits } = makeForkStory("go-on-service");
      const { codex } = story.providers;
      const t = Thread.ref("service");
      const failed = (message: string) =>
        Story.emit(Provider.turnFailed(t, { message, class: "provider_error" }));
      const continues = Story.turnStarts(
        t,
        /stopped before it was done.*Continue where you left off/s,
        {
          provider: codex,
        },
      );
      const refused = failed("401: User not found.");
      return story(
        reports("codex", {
          models: [
            {
              slug: MODEL,
              name: MODEL,
              subProvider: "router",
              isCustom: false,
              capabilities: null,
            },
          ],
        }),
        Story.when(Thread.create(t, { modelSelection: selectionOf("codex") })),
        Story.when(Thread.send(t, "long work")),
        Story.turnStarts(t, "long work", { provider: codex }),
        failed("503: Loading model"),
        pass("30 seconds"),
        continues,
        refused,
        pass("1 second"),
        // Another service of the same account can still work, so this is no matter of the account.
        waits(t, { reason: "temporaryError", inMinutes: 1, attempt: 2 }),
        pass("1 minute"),
        continues,
        refused,
        pass("2 minutes"),
        continues,
        refused,
        pass("5 minutes"),
        continues,
        refused,
        pass("1 hour"),
        waits(t),
        Story.runs(t, ["failed", "failed", "failed", "failed", "failed"]),
      );
    },
  );

  it.effect("stops only the command's owner after switching providers", () => {
    const t = Thread.ref("stop-handoff");
    const stopped: string[] = [];
    let stops: ForkCommandStops.ForkCommandStops["Service"];
    const story = Story.make({
      name: "stop-handoff",
      defaultModel: selectionOf("first"),
      providers: {
        first: {
          driver: "claudeAgent",
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          hasPendingBackgroundWork: Effect.succeed(true),
          stopTask: ({ taskId }) =>
            Effect.sync(() => {
              stopped.push(`first:${taskId}`);
            }),
        },
        codex: {
          driver: "codex",
          stopTask: ({ taskId }) =>
            Effect.sync(() => {
              stopped.push(`codex:${taskId}`);
            }),
        },
      },
      beside: Effect.fnUntraced(function* (server: StoryServer) {
        const services = yield* Layer.build(
          ForkCommandStops.layer.pipe(Layer.provide(ForkFollowUp.layer)),
        ).pipe(Effect.provideContext(server));
        stops = Context.get(services, ForkCommandStops.ForkCommandStops);
      }),
    });
    const stop = (taskId: string) =>
      Story.run(
        `stop ${taskId}`,
        Effect.suspend(() => stops.stop({ threadId: t, taskId })).pipe(
          Effect.mapError(({ message }) => new StepFailed({ message })),
        ),
      );
    return story(
      Story.runningTurn(t, "start the import"),
      Story.emit(
        Provider.backgroundTasks(t, [
          { taskId: "import", kind: "command" },
          { taskId: "shared", kind: "monitor" },
          { taskId: "duplicate", kind: "command" },
        ]),
      ),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "work here", { modelSelection: selectionOf("codex") })),
      Story.turnStarts(t, /work here/, { provider: story.providers.codex }),
      Story.emit(Provider.backgroundTasks(t, [{ taskId: "duplicate", kind: "command" }])),
      Story.emit(Provider.commandItem(t, { id: "gone", command: "pwd", status: "completed" })),
      Story.emit(Provider.commandItem(t, { id: "build", command: "npm run build" })),
      Story.emit(Provider.commandItem(t, { id: "shared", command: "npm test" })),
      Story.emit(Provider.turnCompleted(t)),
      stop("import"),
      stop("build"),
      stop("gone"),
      stop("shared"),
      stop("duplicate"),
      Story.projection(t, () => assert.deepEqual(stopped, ["first:import", "codex:build"])),
    );
  });

  it.effect("continues without a command that the owner stopped, if the agent waits for it", () => {
    const { story, pass, stopsCommand } = makeForkStory("go-on-stopped-command");
    const { first } = story.providers;
    const t = Thread.ref("stopped-command");
    return story(
      Story.runningTurn(t, "work"),
      // A message that left the queue stays the newest run of the thread, though it never ran.
      Story.when(Thread.queue(t, "and the docs")),
      Story.when(Thread.cancelQueued(t, 0)),
      Story.emit(
        Provider.backgroundTasks(t, [
          { taskId: "server", kind: "command", description: "npm run dev" },
          { taskId: "tests", kind: "command", description: "npm test", awaited: true },
          { taskId: "lint", kind: "command", description: "npm run lint", awaited: true },
          { taskId: "slow", kind: "command", description: "npm run build", awaited: true },
          { taskId: "slow-too", kind: "command", description: "npm run docs", awaited: true },
        ]),
      ),
      Story.emit(Provider.turnCompleted(t)),
      stopsCommand(t, "server"),
      pass("1 second"),
      Story.runs(t, ["completed", "cancelled"]),

      stopsCommand(t, "tests"),
      Story.turnStarts(t, /user stopped the background command.*npm test/, { provider: first }),
      stopsCommand(t, "lint"),
      Story.runs(t, ["completed", "cancelled", "running", "queued"]),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, /user stopped the background command.*npm run lint/, { provider: first }),
      Story.emit(Provider.turnCompleted(t)),

      stopsCommand(t, "slow"),
      pass("20 seconds"),
      Story.runs(t, ["completed", "cancelled", "completed", "completed"]),
      pass("10 seconds"),
      Story.turnStarts(t, /user stopped the background command.*npm run build/, {
        provider: first,
      }),
      Story.emit(Provider.turnCompleted(t)),

      // The owner stops the whole thread before the agent has ended the command.
      stopsCommand(t, "slow-too"),
      Story.when(Thread.stop(t)),
      Story.call(first.interruptTurn, { threadId: t }),
      Story.succeed(first.interruptTurn),
      pass("1 minute"),
      Story.runs(t, ["completed", "cancelled", "completed", "completed", "completed"]),
    );
  });

  it.effect("starts the messages that a restart held, once the cut-off turn is done", () => {
    const { story, pass, restart } = makeForkStory("go-on-held-queue");
    const { first } = story.providers;
    const t = Thread.ref("held-queue");
    return story(
      works(t),
      Story.when(Thread.queue(t, "next one", { modelSelection: selectionOf("first") })),
      restart(Story.reconcile("startup", { abortInFlightCalls: true })),
      Story.turnStarts(t, /./, { provider: first }),
      Story.runs(t, ["cancelled", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      Story.turnStarts(t, "next one", { provider: first }),
    );
  });

  it.effect("counts the account wait from queueing during a monitor turn", () => {
    const { story, background, pass, waits } = makeForkStory("queue-monitor");
    const t = Thread.ref("queue-monitor");
    return story(
      works(t),
      background(t, "python train.py"),
      Story.emit(Provider.turnCompleted(t)),
      pass("3 hours"),
      Story.when(
        Thread.queue(t, "Epoch 3", {
          createdBy: "agent",
          creationSource: "provider",
          notification: { source: { kind: "monitor" }, outcome: "updated", summary: "Epoch 3" },
        }),
      ),
      Story.turnStarts(t, "Epoch 3"),
      Story.when(Thread.queue(t, "and the docs", { modelSelection: selectionOf("second") })),
      pass("2 minutes"),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      waits(t, { reason: "backgroundCommand", inMinutes: 8, running: ["python train.py"] }),
    );
  });

  it.effect("starts a message for another account although the old one has a timer", () => {
    const { story, background, pass } = makeForkStory("go-on-queue-timer");
    const { second } = story.providers;
    const t = Thread.ref("queue-timer");
    return story(
      works(t),
      background(t, SCHEDULED_JOB),
      Story.when(Thread.queue(t, "and the docs", { modelSelection: selectionOf("second") })),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      opens(t, second),
      Story.turnStarts(t, /come back by themselves[^]*- Scheduled job/, { provider: second }),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      Story.turnStarts(t, "and the docs", { provider: second }),
    );
  });
});
