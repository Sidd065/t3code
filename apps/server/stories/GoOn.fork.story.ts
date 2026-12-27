import { assert, describe, it } from "@effect/vitest";
import { RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { AUTO_ANSWER, AUTO_PLAN_APPROVAL } from "@t3tools/shared/fork/autoAnswer";

import {
  asks,
  goesOn,
  HOUR_MS,
  makeForkStory,
  MODEL,
  opens,
  resumesOn,
  selectionOf,
  usedUp,
} from "../testkit/ForkKit.ts";
import { Provider, type Steps, Story, Thread } from "../testkit/story/Story.ts";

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
      Story.runningTurn(t, "long work"),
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
      pass("2 minutes"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(a, "work a"),
      Story.runningTurn(b, "work b"),
      Story.runningTurn(c, "work c"),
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

  it.effect("holds a wait, and goes on when the owner says so", () => {
    const { story, pass, act, waits } = makeForkStory("go-on-hold");
    const { second } = story.providers;
    const t = Thread.ref("hold");
    return story(
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "work"),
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
      Story.runningTurn(t, "long work"),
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
      Story.runningTurn(t, "long work"),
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

  it.effect("starts the messages that a restart held, once the cut-off turn is done", () => {
    const { story, pass, restart } = makeForkStory("go-on-held-queue");
    const { first } = story.providers;
    const t = Thread.ref("held-queue");
    return story(
      Story.runningTurn(t, "long work"),
      Story.when(Thread.queue(t, "next one", { modelSelection: selectionOf("first") })),
      restart(Story.reconcile("startup", { abortInFlightCalls: true })),
      Story.turnStarts(t, /./, { provider: first }),
      Story.runs(t, ["cancelled", "queued:held", "running"]),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      Story.turnStarts(t, "next one", { provider: first }),
    );
  });

  it.effect("answers a question that nobody answered", () => {
    const { story, pass, waits } = makeForkStory("go-on-question");
    const { first } = story.providers;
    const [t, answered] = [Thread.ref("question"), Thread.ref("answered")];
    return story(
      Story.runningTurn(t, "long work"),
      asks(t, "ask"),
      pass("1 second"),
      waits(t, { reason: "agentQuestion", inMinutes: 10, step: { type: "answer" } }),
      pass("10 minutes"),
      Story.call(first.respondToRuntimeRequest, {
        requestId: RuntimeRequestId.make("ask"),
        answers: { q: AUTO_ANSWER },
      }),
      Story.succeed(first.respondToRuntimeRequest),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      waits(t),

      Story.runningTurn(answered, "other work"),
      asks(answered, "quick"),
      pass("5 minutes"),
      Story.when(Thread.respond(answered, "quick", { answers: { q: "No" } })),
      Story.call(first.respondToRuntimeRequest, { answers: { q: "No" } }),
      Story.succeed(first.respondToRuntimeRequest),
      pass("1 hour"),
      waits(answered),
    );
  });

  it.effect("waits for an answer as long as the setting says", () => {
    const { story, pass, settings, waits } = makeForkStory("go-on-wait-setting");
    const { first } = story.providers;
    const t = Thread.ref("setting");
    return story(
      settings({ waits: { agentQuestion: null } }),
      Story.runningTurn(t, "long work"),
      asks(t, "ask"),
      pass("3 days"),
      waits(t),
      // A shorter wait counts from the change, so the answer does not come at once.
      settings({ waits: { agentQuestion: 30 } }),
      pass("1 second"),
      waits(t, { reason: "agentQuestion", inMinutes: 30 }),
      pass("30 minutes"),
      Story.call(first.respondToRuntimeRequest, { answers: { q: AUTO_ANSWER } }),
      Story.succeed(first.respondToRuntimeRequest),
    );
  });

  it.effect("allows everything in full access, and asks for the rest elsewhere", () => {
    const { story, pass, settings, waits } = makeForkStory("go-on-permission");
    const { first } = story.providers;
    const [full, careful] = [Thread.ref("full"), Thread.ref("careful")];
    return story(
      Story.runningTurn(full, "long work"),
      Story.emit(Provider.approvalRequest(full, { id: "full" })),
      pass("1 second"),
      Story.call(first.respondToRuntimeRequest, { threadId: full, decision: "accept" }),
      Story.succeed(first.respondToRuntimeRequest),

      Story.when(Thread.create(careful, { runtimeMode: "approval-required" })),
      Story.when(Thread.send(careful, "careful work")),
      Story.turnStarts(careful, "careful work"),
      Story.emit(Provider.approvalRequest(careful, { id: "careful" })),
      pass("5 hours"),
      waits(careful),
      settings({ waits: { permissionRequest: 5 } }),
      pass("5 minutes"),
      Story.call(first.respondToRuntimeRequest, { threadId: careful, decision: "decline" }),
      Story.succeed(first.respondToRuntimeRequest),
    );
  });

  it.effect("approves a plan only when the owner allowed it", () => {
    const { story, pass, settings, waits } = makeForkStory("go-on-plan");
    const { first } = story.providers;
    const t = Thread.ref("plan");
    return story(
      Story.when(Thread.create(t, { interactionMode: "plan" })),
      Story.when(Thread.send(t, "plan it")),
      Story.turnStarts(t, /plan it/),
      Story.emit(Provider.plan(t, { id: "plan", kind: "proposed_plan", markdown: "# Plan" })),
      Story.emit(Provider.turnCompleted(t)),
      pass("5 hours"),
      waits(t),
      settings({ waits: { planApproval: 20 } }),
      pass("20 minutes"),
      Story.projection(t, ({ thread }) => assert.equal(thread.interactionMode, "default")),
      Story.call(first.resumeThread, { threadId: t }),
      Story.succeed(first.resumeThread),
      Story.turnStarts(t, new RegExp(AUTO_PLAN_APPROVAL), { provider: first }),
      Story.emit(Provider.turnCompleted(t)),
      pass("5 hours"),
      Story.runs(t, ["completed", "completed"]),
    );
  });

  it.effect("ends work in the background after its wait, and tells the agent", () => {
    const { story, background, pass, waits } = makeForkStory("go-on-background");
    const { second } = story.providers;
    const t = Thread.ref("background");
    return story(
      Story.runningTurn(t, "long work"),
      background(t, "python train.py"),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      waits(t, { reason: "accountUsedUp", inMinutes: 10, running: ["python train.py"] }),
      pass("10 minutes"),
      opens(t, second),
      Story.turnStarts(t, /ended the work[^]*- python train\.py/, { provider: second }),
    );
  });

  it.effect("ends work in the background that the thread does not show", () => {
    const { story, hiddenWork, pass } = makeForkStory("go-on-hidden-work");
    const { second } = story.providers;
    const t = Thread.ref("hidden-work");
    return story(
      Story.runningTurn(t, "long work"),
      hiddenWork(),
      usedUp(t, 3 * HOUR_MS),
      pass("10 minutes"),
      opens(t, second),
      Story.turnStarts(t, /Work that still ran in the background has ended/, { provider: second }),
    );
  });

  it.effect("lets work in the background finish when its wait has no end", () => {
    const { story, background, pass, settings, waits } = makeForkStory("go-on-background-ends");
    const { second } = story.providers;
    const t = Thread.ref("background-ends");
    return story(
      settings({ waits: { backgroundCommand: null } }),
      Story.runningTurn(t, "long work"),
      background(t, "python train.py"),
      usedUp(t, 3 * HOUR_MS),
      pass("1 hour"),
      waits(t, { reason: "backgroundCommand", inMinutes: 120.5, running: ["python train.py"] }),
      background(t),
      pass("1 second"),
      resumesOn(t, second),
    );
  });
});
