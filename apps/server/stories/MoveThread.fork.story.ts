import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import {
  CLAUDE_MODEL,
  goesOn,
  HOUR_MS,
  makeForkStory,
  opens,
  resumesOn,
  SCHEDULED_JOB,
  selectionOf,
  usedUp,
  WAKEUP,
  works,
} from "../testkit/ForkKit.ts";
import { Provider, type Steps, Story, Thread } from "../testkit/story/Story.ts";

const [toFirst, toSecond, toCodex] = (["first", "second", "codex"] as const).map((name) => ({
  instanceId: selectionOf(name).instanceId,
}));

const isOn = (thread: ThreadId, selection: ModelSelection): Steps =>
  Story.projection(thread, (projection) =>
    assert.deepEqual(projection.thread.modelSelection, selection),
  );

describe("Fork: threads that the owner moves", () => {
  it.effect("moves an idle thread at once, with its conversation", () => {
    const { story, move, moveAll, pass, waits } = makeForkStory("move-idle");
    const { second } = story.providers;
    const [t, elsewhere] = [Thread.ref("idle"), Thread.ref("elsewhere")];
    const other = { ...selectionOf("first"), model: CLAUDE_MODEL };
    return story(
      Story.runningTurn(t, "work"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.setModel(t, other)),
      move(t, toCodex!, { withoutModel: [t] }),
      move(t, toSecond!),
      pass("1 second"),
      waits(t),
      isOn(t, { ...other, ...toSecond! }),
      Story.when(Thread.send(t, "next")),
      opens(t, second),
      Story.turnStarts(t, "next", { provider: second }),
      Story.emit(Provider.turnCompleted(t)),

      Story.runningTurn(elsewhere, "work on the first account"),
      Story.emit(Provider.turnCompleted(elsewhere)),
      moveAll("second", toFirst!),
      moveAll("first", toCodex!),
      pass("1 second"),
      isOn(t, { ...other, ...toFirst! }),
      isOn(elsewhere, selectionOf("codex")),
    );
  });

  it.effect.each([
    { kind: "command", taskId: "train" },
    SCHEDULED_JOB,
    { kind: "monitor", taskId: "watch" },
  ] as const)("keeps $taskId running on the old provider after a move", (task) => {
    const { story, hiddenWork, move, pass, waits } = makeForkStory(`handoff-${task.taskId}`);
    const { codex } = story.providers;
    const t = Thread.ref("handoff");
    return story(
      works(t),
      hiddenWork(),
      Story.emit(Provider.backgroundTasks(t, [task])),
      Story.emit(Provider.turnCompleted(t)),
      move(t, toCodex!),
      pass("1 second"),
      waits(t),
      isOn(t, selectionOf("codex")),
      Story.when(Thread.send(t, "continue")),
      Story.turnStarts(t, /continue/, { provider: codex }),
      Story.projection(t, ({ providerThreads }) => {
        const original = providerThreads.find(
          (thread) => thread.providerInstanceId === selectionOf("first").instanceId,
        );
        assert.isOk(original?.providerSessionId);
        assert.deepEqual(
          original?.pendingBackgroundTasks?.map(({ taskId }) => taskId),
          [task.taskId],
        );
      }),
    );
  });

  it.effect("moves a running thread after its turn, and takes its queued messages along", () => {
    const { story, move, pass, waits } = makeForkStory("move-running");
    const { second } = story.providers;
    const t = Thread.ref("running");
    return story(
      works(t),
      Story.when(Thread.queue(t, "next one", { modelSelection: selectionOf("first") })),
      move(t, toSecond!),
      pass("1 hour"),
      waits(t, {
        reason: "move",
        inMinutes: null,
        step: { type: "goOn", selection: selectionOf("second") },
      }),
      isOn(t, selectionOf("first")),
      Story.emit(Provider.turnCompleted(t)),
      opens(t, second),
      Story.turnStarts(t, "next one", { provider: second }),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      waits(t),
      isOn(t, selectionOf("second")),
    );
  });

  it.effect("changes only the model while the turn runs", () => {
    const { story, move, pass, waits } = makeForkStory("move-model");
    const { first } = story.providers;
    const t = Thread.ref("model");
    return story(
      works(t),
      move(t, { ...toFirst!, model: CLAUDE_MODEL }),
      Story.advance("1 second"),
      Story.call(first.applyModelSelection, { threadId: t }),
      Story.succeed(first.applyModelSelection),
      pass("1 second"),
      waits(t),
      isOn(t, { ...toFirst!, model: CLAUDE_MODEL }),
      Story.runs(t, ["running"]),
    );
  });

  it.effect("ends work in the background after its wait, and tells the agent", () => {
    const { story, background, move, pass, waits } = makeForkStory("move-background");
    const { second } = story.providers;
    const t = Thread.ref("background");
    return story(
      Story.runningTurn(t, "work"),
      background(t, "python train.py", SCHEDULED_JOB),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 hour"),
      move(t, toSecond!),
      pass("1 second"),
      waits(t, { reason: "backgroundCommand", inMinutes: 10, running: ["python train.py"] }),

      // A turn that the work itself starts does not make its wait longer.
      pass("7 minutes"),
      Story.when(
        Thread.queue(t, "Epoch 3", {
          createdBy: "agent",
          creationSource: "provider",
          notification: { source: { kind: "monitor" }, outcome: "updated", summary: "Epoch 3" },
        }),
      ),
      Story.turnStarts(t, "Epoch 3"),
      Story.emit(Provider.turnCompleted(t)),
      pass("3 minutes"),
      opens(t, second),
      Story.turnStarts(
        t,
        /moved to another account[^]*- shell: python train\.py[^]*come back by themselves[^]*- Scheduled job/,
        { provider: second },
      ),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      waits(t),
      isOn(t, selectionOf("second")),
    );
  });

  it.effect("does not wait for the timers of the agent", () => {
    const { story, background, move, pass, waits } = makeForkStory("move-timers");
    const { second } = story.providers;
    const t = Thread.ref("timers");
    return story(
      Story.runningTurn(t, "work"),
      background(t, SCHEDULED_JOB, WAKEUP),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 hour"),
      move(t, toSecond!),
      pass("1 second"),
      opens(t, second),
      Story.turnStarts(t, /Scheduled wakeup[^]*come back by themselves[^]*- Scheduled job/, {
        provider: second,
      }),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      waits(t),
      isOn(t, selectionOf("second")),
    );
  });

  it.effect("lets a thread that stopped go on at once where it went", () => {
    const { story, move, pass, waits } = makeForkStory("move-used-up");
    const { first, second } = story.providers;
    const [t, full] = [Thread.ref("used-up"), Thread.ref("full")];
    return story(
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("1 minute"),
      move(t, toSecond!),
      pass("1 second"),
      resumesOn(t, second),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      waits(t),

      // An account without room is no place to go, and the thread stays where it went instead.
      Story.when(Thread.create(full, { modelSelection: selectionOf("second") })),
      Story.when(Thread.send(full, "other work")),
      Story.turnStarts(full, "other work", { provider: second }),
      Story.emit(Provider.turnFailed(full, { message: "Overloaded", code: "api_error_529" })),
      move(full, toFirst!),
      pass("1 second"),
      opens(full, first, "second"),
      goesOn(full, first),
      usedUp(full, 3 * HOUR_MS),
      pass("1 second"),
      opens(full, second, "second"),
      goesOn(full, second),
      Story.emit(Provider.turnCompleted(full)),
      pass("5 hours"),
      waits(full),
      isOn(full, selectionOf("second")),
    );
  });

  it.effect("takes a move back", () => {
    const { story, move, pass, waits } = makeForkStory("move-back");
    const t = Thread.ref("back");
    return story(
      works(t),
      move(t, toSecond!),
      pass("1 second"),
      waits(t, { reason: "move", inMinutes: null }),
      move(t, null),
      pass("1 second"),
      waits(t),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 hour"),
      isOn(t, selectionOf("first")),
    );
  });
});
