import { assert, describe, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { AUTO_ANSWER, AUTO_PLAN_APPROVAL } from "@t3tools/shared/fork/autoAnswer";

import {
  asks,
  goesOn,
  guestWrites,
  HOUR_MS,
  makeForkStory,
  opens,
  resumesOn,
  SCHEDULED_JOB,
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

  it.effect("keeps a parent waiting while a command of the delegated thread is stopped", () => {
    const { story, pass, stopsCommand } = makeForkStory("go-on-delegated-command");
    const { first } = story.providers;
    const [parent, child] = [Thread.ref("parent"), Thread.ref("child")];
    let childId = child;
    const lists = (...taskIds: ReadonlyArray<string>) =>
      Story.emit(
        Provider.backgroundTasks(
          child,
          taskIds.map((taskId) => ({
            taskId,
            kind: "command",
            description: taskId,
            awaited: true,
          })),
        ),
      );
    const hasNoResult = (index: number) =>
      Story.projection(parent, ({ subagents }) => assert.isNull(subagents[index]?.result));
    return story(
      Story.runningTurn(parent, "delegate the tests"),
      Story.when(Thread.delegate(parent, "run them", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, ({ subagents }) => {
        childId = subagents[0]!.childThreadId!;
      }),
      lists("slow tests"),
      Story.emit(Provider.assistantMessage(child, "I WAIT")),
      Story.emit(Provider.turnCompleted(child)),
      stopsCommand(() => childId, "slow tests"),
      // The agent does not list the command any more, but answers later.
      lists(),
      pass("20 seconds"),
      hasNoResult(0),
      pass("10 seconds"),
      Story.turnStarts(child, /user stopped the background command.*slow tests/),
      Story.emit(Provider.assistantMessage(child, "DONE WITHOUT")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /DONE WITHOUT/, { provider: first }),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.send(child, "run them again")),
      opens(child, first),
      Story.turnStarts(child, "run them again"),
      lists("slow build"),
      Story.emit(Provider.assistantMessage(child, "I WAIT AGAIN")),
      Story.emit(Provider.turnCompleted(child)),
      stopsCommand(() => childId, "slow build"),
      Story.when(Thread.stop(child)),
      Story.call(first.interruptTurn, { threadId: child }),
      Story.succeed(first.interruptTurn),
      lists(),
      pass("20 seconds"),
      hasNoResult(1),
      pass("10 seconds"),
      Story.turnStarts(parent, /I WAIT AGAIN/, { provider: first }),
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

  it.effect(
    "gives a pending permission the full wait after switching from reject to approve",
    () => {
      const { story, pass, settings, waits, act } = makeForkStory("permission-timeout-choice");
      const { first } = story.providers;
      const t = Thread.ref("permission");
      return story(
        settings({ waits: { permissionRequest: 5, permissionAction: "reject" } }),
        Story.when(Thread.create(t, { runtimeMode: "approval-required" })),
        Story.when(Thread.send(t, "check")),
        Story.turnStarts(t, "check"),
        Story.emit(Provider.approvalRequest(t, { id: "one" })),
        pass("4 minutes"),
        waits(t, { reason: "permissionRequest", inMinutes: 1, step: { type: "decline" } }),
        settings({ waits: { permissionAction: "approve" } }),
        pass("1 minute"),
        waits(t, { reason: "permissionRequest", inMinutes: 4, step: { type: "allow" } }),
        act(t, { type: "hold" }),
        pass("6 minutes"),
        waits(t, { reason: "permissionRequest", inMinutes: null, held: true }),
        act(t, { type: "release" }),
        pass("5 minutes"),
        Story.call(first.respondToRuntimeRequest, { threadId: t, decision: "accept" }),
        Story.succeed(first.respondToRuntimeRequest),
      );
    },
  );

  it.effect("keeps Never waiting even with Approve selected and honors At once", () => {
    const { story, pass, settings, waits } = makeForkStory("permission-never");
    const { first } = story.providers;
    const t = Thread.ref("permission");
    return story(
      settings({ waits: { permissionAction: "approve", permissionRequest: null } }),
      Story.when(Thread.create(t, { runtimeMode: "approval-required" })),
      Story.when(Thread.send(t, "check")),
      Story.turnStarts(t, "check"),
      Story.emit(Provider.approvalRequest(t, { id: "one" })),
      pass("5 hours"),
      waits(t),
      settings({ waits: { permissionRequest: 0 } }),
      pass("1 second"),
      Story.call(first.respondToRuntimeRequest, { threadId: t, decision: "accept" }),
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
      pass("15 minutes"),
      // Nobody could look at the plan meanwhile.
      Story.when(Thread.archive(t)),
      pass("1 hour"),
      Story.when(Thread.unarchive(t)),
      pass("1 second"),
      waits(t, { reason: "planApproval", inMinutes: 20 }),
      settings({ waits: { planApproval: 5 } }),
      Story.advance("1 second"),
      waits(t, { reason: "planApproval", inMinutes: 10 }),
      pass("10 minutes"),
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
    const { story, pass, settings, act, waits } = makeForkStory("go-on-guest");
    const agent = story.providers.own;
    const [own, plan] = [Thread.ref("own-server"), Thread.ref("plan-account")];
    const writes = (threadId: typeof own) => guestWrites(threadId, "Anna", "Does it work?");
    return story(
      Story.when(Thread.create(own, { modelSelection: selectionOf("own") })),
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
      Story.turnStarts(
        own,
        /^Message from guest "Anna", through a link[^\n]+:\n\nDoes it work\?$/,
        {
          provider: agent,
        },
      ),
      Story.emit(Provider.turnCompleted(own)),
      pass("1 day"),
      waits(own, { reason: "guestMessage", held: true, inMinutes: null }),
    );
  });

  it.effect("asks the owner before a guest's failed turn goes to an account of theirs", () => {
    const { story, pass, settings, rule, act, waits } = makeForkStory("go-on-guest-failed");
    const { own, first } = story.providers;
    const t = Thread.ref("guest-failed");
    const [server, claude] = [selectionOf("own"), selectionOf("first")];
    const standIn = { driver: ProviderDriverKind.make("claudeAgent"), model: claude.model };
    const fails = (message: string, code: string) =>
      Story.emit(Provider.turnFailed(t, { message, code }));
    const goesOnAlone = Story.turnStarts(t, /stopped before it was done/, { provider: own });
    return story(
      settings({ waits: { guestMessage: 0, accountUsedUp: 0 } }),
      Story.when(Thread.create(t, { modelSelection: server })),
      rule(t, { whenAllUsedUp: { type: "goOn", standIn } }),
      guestWrites(t, "Anna", "Does it work?"),
      pass("1 second"),
      Story.turnStarts(t, /Does it work\?$/, { provider: own }),
      // On the same server it goes on by itself.
      fails("Overloaded", "api_error_529"),
      pass("30 seconds"),
      goesOnAlone,
      usedUp(t, 3 * HOUR_MS),
      pass("1 hour"),
      waits(t, {
        reason: "accountUsedUp",
        inMinutes: 120.5,
        step: { type: "goOn", selection: server },
        takeOver: claude,
      }),
      pass("121 minutes"),
      goesOnAlone,
      fails("Invalid key", "api_error_401"),
      pass("50 minutes"),
      waits(t, { reason: "accountSignedOut", guest: true, inMinutes: null, takeOver: claude }),
      act(t, { type: "goOnNow" }),
      Story.turnStarts(t, /Does it work\?/, { provider: first }),
    );
  });

  it.effect("gives a guest's message back to the owner when the thread leaves its server", () => {
    const { story, pass, settings, rule } = makeForkStory("go-on-guest-queued");
    const { own, first } = story.providers;
    const t = Thread.ref("guest-queued");
    const { model } = selectionOf("first");
    const standIn = { driver: ProviderDriverKind.make("claudeAgent"), model };
    return story(
      settings({ waits: { guestMessage: 0, accountUsedUp: 0 } }),
      Story.when(Thread.create(t, { modelSelection: selectionOf("own") })),
      rule(t, { whenAllUsedUp: { type: "goOn", standIn } }),
      Story.when(Thread.send(t, "long work")),
      Story.turnStarts(t, "long work", { provider: own }),
      guestWrites(t, "Anna", "Does it work?"),
      pass("1 second"),
      Story.when(Thread.queue(t, "And the docs")),
      Story.runs(t, ["running", "queued", "queued"]),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      Story.call(own.unloadThread, { threadId: t }),
      Story.succeed(own.unloadThread),
      Story.turnStarts(t, /^(?![^]*Does it work)[^]*long work/, { provider: first }),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, /^(?![^]*Does it work)[^]*And the docs/, { provider: first }),
      Story.runs(t, ["failed", "cancelled", "completed", "running"]),
      Story.projection(t, ({ thread }) => {
        const [message] = thread.guestShare?.messages ?? [];
        assert.deepInclude(message, { text: "Does it work?", status: "pending" });
      }),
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
      Story.turnStarts(t, /moved to another account[^]*- shell: python train\.py/, {
        provider: second,
      }),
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
      background(t, "python train.py", SCHEDULED_JOB),
      usedUp(t, 3 * HOUR_MS),
      pass("1 hour"),
      waits(t, { reason: "backgroundCommand", inMinutes: 120.5, running: ["python train.py"] }),
      background(t, SCHEDULED_JOB),
      pass("1 second"),
      opens(t, second),
      Story.turnStarts(t, /come back by themselves[^]*- Scheduled job/, { provider: second }),
    );
  });
});
