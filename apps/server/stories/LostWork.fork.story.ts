import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

import {
  losesWork,
  lostWork,
  makeForkStory,
  opens,
  SCHEDULED_JOB,
  selectionOf,
  works,
} from "../testkit/ForkKit.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { StubTurn } from "../testkit/story/StubAdapter.ts";

describe("Fork: agents hear of the work in the background that they lost", () => {
  it.effect("wakes the agent for a command that nobody waits for", () => {
    const { story, background, waitFor, hears, pass } = makeForkStory("lost-command");
    const [t, item] = [Thread.ref("lost-command"), Thread.ref("lost-command-item")];
    return story(
      Story.runningTurn(t, "start the shop"),
      background(t, "npm run dev", SCHEDULED_JOB),
      Story.emit(Provider.turnCompleted(t)),
      // Codex shows a command in the background as a step of its turn.
      Story.runningTurn(item, "watch the shop"),
      Story.emit(Provider.commandItem(item, { id: "watch", command: "npm run watch" })),
      Story.emit(Provider.turnCompleted(item)),
      Story.reconcile("startup"),
      Story.turnStarts(item, /- shell: npm run watch/),
      Story.turnStarts(
        t,
        /server restarted[^]*- shell: npm run dev.*\nThese scheduled jobs come back[^]*- Scheduled job/,
      ),
      waitFor(t, 1),
      pass("1 second"),
      hears(t, "completed"),
    );
  });

  it.effect("counts work left on another provider and wakes the current agent once", () => {
    const { story, background } = makeForkStory("left-claude");
    const { codex } = story.providers;
    const t = Thread.ref("left-claude");
    return story(
      Story.runningTurn(t, "start the import"),
      background(t, "npm run import"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "go on here", { modelSelection: selectionOf("codex") })),
      Story.turnStarts(t, /go on here/, { provider: codex }),
      Story.emit(Provider.turnCompleted(t)),
      Story.shell(t, (shell) =>
        assert.deepEqual(
          shell.pendingBackgroundTasks?.map(({ taskId }) => taskId),
          ["task-0"],
        ),
      ),
      Story.reconcile("startup"),
      Story.turnStarts(t, /- shell: npm run import/, { provider: codex }),
      Story.emit(Provider.turnCompleted(t)),
      Story.reconcile("startup"),
      Story.runs(t, ["completed", "completed", "completed"]),
    );
  });

  it.effect("reports lost work after /compact finishes", () => {
    const { story, background } = makeForkStory("compacted");
    const { first } = story.providers;
    const t = Thread.ref("compacted");
    return story(
      Story.runningTurn(t, "start the import"),
      background(t, "npm run import"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "/compact")),
      Story.call(first.compactThread, { threadId: t }),
      Story.succeed(first.compactThread),
      Story.emit(Provider.turnRunning(t)),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["completed", "completed"]),
      Story.reconcile("startup"),
      Story.turnStarts(t, /- shell: npm run import/),
    );
  });

  it.effect("limits repeated crashes even if the turn finishes before its job crashes", () => {
    const { story, background } = makeForkStory("crash-loop");
    const t = Thread.ref("crash-loop");
    return story(
      Story.runningTurn(t, "start the import"),
      ...Array.from({ length: 3 }, () => [
        background(t, "npm run import"),
        Story.emit(Provider.turnCompleted(t)),
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t, /- shell: npm run import/),
      ]).flat(),
      background(t, "npm run import"),
      Story.emit(Provider.turnCompleted(t)),
      Story.advance("8 minutes"),
      Story.reconcile("startup"),
      Story.runs(t, ["completed", "completed", "completed", "completed"]),
    );
  });

  it.effect("wakes the agent when its account gets a new token", () => {
    const { story, act, background, getsNewTokens, pass } = makeForkStory("lost-new-token");
    const { first, second } = story.providers;
    const [idle, busy, stopped] = [Thread.ref("idle"), Thread.ref("busy"), Thread.ref("stopped")];
    return story(
      Story.runningTurn(idle, "start the shop"),
      background(idle, "npm run dev"),
      Story.emit(Provider.turnCompleted(idle)),
      works(stopped),
      background(stopped, "npm test"),
      Story.emit(Provider.turnFailed(stopped, { message: "Invalid token", code: "api_error_401" })),
      works(busy),
      pass("1 minute"),
      getsNewTokens(),
      Story.call(first.interruptTurn, { threadId: busy }),
      Story.succeed(first.interruptTurn),
      opens(idle, first),
      Story.turnStarts(idle, /- shell: npm run dev/),
      pass("30 seconds"),
      opens(busy, first),
      Story.turnStarts(busy, /Continue where you left off/),
      Story.runs(stopped, ["failed"]),
      act(stopped, { type: "goOnNow" }),
      opens(stopped, second),
      Story.turnStarts(stopped, /- shell: npm test/, { provider: second }),
    );
  });

  it.effect("tells the agent at its next try what ended with its process", () => {
    const { story, background, pass } = makeForkStory("lost-in-a-turn");
    const t = Thread.ref("lost-in-a-turn");
    return story(
      works(t),
      background(t, "npm run import"),
      losesWork(t, "npm run import"),
      background(t),
      Story.emit(Provider.turnFailed(t, { message: "Killed", class: "transport_error" })),
      pass("30 seconds"),
      Story.turnStarts(t, /the agent runtime process exited, and[^]*- shell: npm run import/),
      Story.emit(Provider.turnCompleted(t)),
      pass("7 hours"),
      Story.runs(t, ["failed", "completed"]),
    );
  });

  it.effect("leaves an agent at rest that the owner ended by force", () => {
    const { story, background, forceStops, pass } = makeForkStory("force-stopped");
    const [t, other] = [Thread.ref("process-ends"), Thread.ref("session-ends")];
    const ends = new Map<string, () => unknown>();
    const kill = (threadId: string) =>
      Effect.sync(() => {
        ends.get(threadId)!();
        return true;
      });
    const onKill = (threadId: ThreadId, end: (turn: StubTurn) => unknown) =>
      Story.emit({
        _tag: "ProviderEventBuilder",
        label: "a process that can be killed",
        threadId,
        build: (turn) =>
          Effect.sync(() => {
            ends.set(turn.threadId, () => end(turn));
            return { events: [] };
          }),
      });
    return story(
      Story.runningTurn(t, "start the shop"),
      background(t, "npm run dev"),
      onKill(t, (turn) => Queue.offerUnsafe(turn.session, lostWork(turn, "npm run dev"))),
      Story.emit(Provider.turnCompleted(t)),
      Story.runningTurn(other, "start the shop"),
      background(other, "npm run dev"),
      onKill(other, ({ session }) => Queue.endUnsafe(session)),
      Story.emit(Provider.turnCompleted(other)),
      forceStops(t),
      forceStops(other),
      pass("1 hour"),
      Story.runs(t, ["completed"]),
      Story.runs(other, ["completed"]),
    ).pipe(Effect.provideService(AgentScope, { ...AgentScope.defaultValue(), kill }));
  });

  it.effect("does not report the finished work of a delegated thread again", () => {
    const { story, background, pass } = makeForkStory("lost-delegated-command");
    const [parent, child] = [Thread.ref("parent"), Thread.ref("child")];
    return story(
      Story.runningTurn(parent, "delegate the shop"),
      Story.when(Thread.delegate(parent, "start it", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      background(child, "npm run dev"),
      Story.emit(Provider.assistantMessage(child, "IT RUNS")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /IT RUNS/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.reconcile("startup"),
      Story.turnStarts(child, /- shell: npm run dev/),
      Story.emit(Provider.assistantMessage(child, "IT RUNS AGAIN")),
      Story.emit(Provider.turnCompleted(child)),
      pass("1 hour"),
      Story.runs(parent, ["completed", "completed"]),
      Story.projection(parent, ({ subagents }) =>
        assert.deepInclude(subagents[0], { status: "completed", result: "IT RUNS" }),
      ),
    );
  });
});
