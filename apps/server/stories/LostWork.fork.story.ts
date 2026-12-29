import { assert, describe, it } from "@effect/vitest";

import { makeForkStory, SCHEDULED_JOB } from "../testkit/ForkKit.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Fork: a restart costs no work in the background", () => {
  it.effect("wakes the agent for a command that nobody waits for", () => {
    const { story, background, waitFor, hears, pass } = makeForkStory("lost-command");
    const t = Thread.ref("lost-command");
    return story(
      Story.runningTurn(t, "start the shop"),
      background(t, "npm run dev", SCHEDULED_JOB),
      Story.emit(Provider.turnCompleted(t)),
      Story.reconcile("startup"),
      Story.turnStarts(
        t,
        /server restarted[^]*- shell: npm run dev[^]*come back by themselves[^]*- Scheduled job/,
      ),
      waitFor(t, 1),
      pass("1 second"),
      hears(t, "completed"),
    );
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
