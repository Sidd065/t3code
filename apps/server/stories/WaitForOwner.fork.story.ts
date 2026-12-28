import { assert, describe, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { AUTO_ANSWER, AUTO_PLAN_APPROVAL } from "@t3tools/shared/fork/autoAnswer";

import {
  asks,
  goesOn,
  guestWrites,
  HOUR_MS,
  makeForkStory,
  opens,
  OWN_SERVER,
  resumesOn,
  selectionOf,
  usedUp,
  works,
} from "../testkit/ForkKit.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Fork: threads do not wait for the owner without an end", () => {
  it.effect("keeps a parent waiting for a delegated thread only while that goes on soon", () => {
    const { story, pass, act } = makeForkStory("go-on-delegated");
    const { first, second } = story.providers;
    const [parent, child] = [Thread.ref("parent"), Thread.ref("child")];
    const hasNoResult = (index: number) =>
      Story.projection(parent, ({ subagents }) => assert.isNull(subagents[index]?.result));
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review it", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      pass("2 minutes"),
      usedUp(child, 3 * HOUR_MS),
      pass("9 minutes"),
      hasNoResult(0),
      pass("1 minute"),
      resumesOn(child, second),
      Story.emit(Provider.assistantMessage(child, "REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      opens(parent, first),
      Story.turnStarts(parent, /REVIEWED/, { provider: first }),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.send(child, "review it again")),
      opens(child, second),
      Story.turnStarts(child, "review it again", { provider: second }),
      Story.emit(Provider.turnFailed(child, { message: "Overloaded", code: "api_error_529" })),
      pass("30 seconds"),
      hasNoResult(1),
      goesOn(child, second),
      usedUp(child, 3 * HOUR_MS),
      pass("1 second"),
      hasNoResult(1),
      act(child, { type: "hold" }),
      pass("1 second"),
      Story.turnStarts(parent, /Usage limit reached/, { provider: first }),
    );
  });

  it.effect("does not call a thread done that goes on by itself", () => {
    const { story, pass, act, waitFor, hears } = makeForkStory("go-on-waited-for");
    const { second } = story.providers;
    const [t, left] = [Thread.ref("waited-for"), Thread.ref("left-alone")];
    return story(
      works(left),
      usedUp(left, 5 * HOUR_MS),
      waitFor(left),
      pass("1 second"),
      hears(left, undefined),
      act(left, { type: "hold" }),
      pass("1 minute"),
      hears(left, "failed"),

      works(t),
      waitFor(t),
      usedUp(t, 3 * HOUR_MS),
      pass("9 minutes"),
      hears(t, undefined),
      pass("1 minute"),
      resumesOn(t, second),
      pass("1 minute"),
      hears(t, undefined),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      hears(t, "completed"),
    );
  });

  it.effect("starts a delegated thread at once although its account is used up", () => {
    const { story, pass } = makeForkStory("go-on-delegated-used-up");
    const { first, second } = story.providers;
    const [parent, one, two] = [Thread.ref("lead"), Thread.ref("one"), Thread.ref("two")];
    return story(
      Story.runningTurn(parent, "delegate two reviews"),
      ...[one, two].flatMap((child) => [
        Story.when(Thread.delegate(parent, "review it", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review it/, { provider: first }),
        usedUp(child, 3 * HOUR_MS),
        pass("1 second"),
        resumesOn(child, second),
      ]),
    );
  });

  it.effect("answers a question that nobody answered", () => {
    const { story, pass, act, waits } = makeForkStory("go-on-question");
    const { first } = story.providers;
    const [t, answered] = [Thread.ref("question"), Thread.ref("answered")];
    return story(
      works(t),
      asks(t, "ask"),
      pass("1 second"),
      waits(t, { reason: "agentQuestion", inMinutes: 10, step: { type: "answer" } }),
      pass("9 minutes"),
      act(t, { type: "answering" }),
      waits(t, { reason: "agentQuestion", inMinutes: 10 }),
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
      works(t),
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
      works(full),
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

  it.effect("gives the agent what a guest wrote, but only on a server of the owner", () => {
    const { story, pass, settings, act, waits, reports } = makeForkStory("go-on-guest");
    const { codex } = story.providers;
    const [own, plan] = [Thread.ref("own-server"), Thread.ref("plan-account")];
    const writes = (threadId: typeof own) => guestWrites(threadId, "Anna", "Does it work?");
    return story(
      reports("codex", OWN_SERVER),
      Story.when(Thread.create(own, { modelSelection: selectionOf("codex") })),
      Story.when(Thread.create(plan)),
      writes(own),
      pass("1 day"),
      waits(own),
      settings({ waits: { guestMessage: 10 } }),
      writes(plan),
      guestWrites(own, "Ben", "Please do not send this"),
      pass("1 second"),
      waits(plan),
      waits(
        own,
        { reason: "guestMessage", inMinutes: 10 },
        { reason: "guestMessage", inMinutes: 10 },
      ),
      act(own, { type: "hold" }, "guest:Ben: Please do not send this"),
      pass("10 minutes"),
      Story.turnStarts(own, /^Message from guest Anna, through a link[^\n]+:\n\nDoes it work\?$/, {
        provider: codex,
      }),
      Story.emit(Provider.turnCompleted(own)),
      pass("1 day"),
      waits(own, { reason: "guestMessage", held: true, inMinutes: null }),
    );
  });

  it.effect("ends work in the background after its wait, and tells the agent", () => {
    const { story, background, pass, waits } = makeForkStory("go-on-background");
    const { second } = story.providers;
    const t = Thread.ref("background");
    return story(
      works(t),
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
      works(t),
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
      works(t),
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
