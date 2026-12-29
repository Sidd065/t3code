/** Stops one background command of an agent, while everything else in the thread goes on. */
import { backgroundWorkNotification } from "@t3tools/provider-core/server/notification";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkCommandStopInput } from "@t3tools/contracts/fork/commandStops";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { isScheduledJob } from "@t3tools/shared/fork/backgroundTasks";
import { goesOnAfter, waitsForCommand } from "@t3tools/shared/fork/commandStops";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ForkFollowUp from "./ForkFollowUp.ts";

const MESSAGES = {
  unsupported: "This agent cannot stop a single command.",
  failed: "The agent refused or did not answer. Try again.",
  notTold: "The command was stopped, but the agent could not be told. Send it a message.",
};

export class ForkCommandStopError extends Schema.TaggedError<ForkCommandStopError>()(
  "ForkCommandStopError",
  {
    reason: Schema.Literals(["unsupported", "failed", "notTold"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return MESSAGES[this.reason];
  }
}

const isStopError = Schema.is(ForkCommandStopError);

export class ForkCommandStops extends Context.Service<
  ForkCommandStops,
  { readonly stop: (input: ForkCommandStopInput) => Effect.Effect<void, ForkCommandStopError> }
>()("t3/fork/ForkCommandStops") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { toBeTold } = yield* ForkFollowUp.ForkFollowUp;
  const scope = yield* Effect.scope;

  /** No agent wakes up for a command that a person stopped, so one that waits for it would wait on. */
  const goOnWithout = Effect.fn("ForkCommandStops.goOnWithout")(
    function* (threadId: ThreadId, task: OrchestrationV2PendingBackgroundTask) {
      const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
        latestStartedRunOnly: true,
      });
      const run = runs.at(-1);
      if (run === undefined || !goesOnAfter(run)) return;
      // The owner stopped the whole thread, maybe while the agent still ended the command.
      if (yield* projections.hasRunInterruptRequest(threadId, run.id)) return;

      const kind = task.kind === "monitor" ? "monitor" : "command";
      const command = task.command ?? task.description;
      const id = `fork-stopped-command:${threadId}:${task.taskId}`;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:${id}`),
        messageId: MessageId.make(`message:${id}`),
        threadId,
        text: `The user stopped the background ${kind} you were waiting for. Continue without it: ${command ?? task.taskId}`,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        notification: {
          ...backgroundWorkNotification([
            { kind, label: task.description ?? command, outcome: "cancelled" },
          ]),
          ...(command === undefined ? {} : { detail: command }),
        },
        createdBy: "agent",
        creationSource: "server",
      });
    },
    Effect.mapError((cause) => new ForkCommandStopError({ reason: "notTold", cause })),
  );

  /**
   * The agent waits for nothing between the end of the command and the message. The parent of a
   * delegated thread must not take that for its end, and looks at it again afterwards.
   */
  const whileToBeTold = <E>(threadId: ThreadId, tell: Effect.Effect<void, E>) =>
    Effect.suspend(() => {
      const entry = { threadId };
      toBeTold.add(entry);
      const lookAgain = Effect.suspend(() => {
        toBeTold.delete(entry);
        return Effect.ignore(threads.recoverDelegatedTask(threadId), { log: true });
      });
      return Effect.ensuring(tell, lookAgain);
    });

  const stopNow = Effect.fn("ForkCommandStops.stop")(
    function* ({ threadId, taskId }: ForkCommandStopInput) {
      if (isScheduledJob(taskId)) return;
      const { providerThreads, turnItems } = yield* orchestrator.getThreadRecords(
        threadId,
        ["providerThreads", "turnItems"],
        {
          turnItemTypes: ["command_execution"],
          turnItemStatuses: ["pending", "running", "waiting"],
        },
      );
      // The button sends only a task id. It can outlive the command, and two agents can
      // use the same id. A roster and a turn item can also describe the same command.
      const owners = new Set(
        providerThreads
          .filter((thread) => thread.pendingBackgroundTasks?.some((task) => task.taskId === taskId))
          .map(({ id }) => id),
      );
      for (const item of turnItems) {
        if ((item.nativeItemRef?.nativeId || item.id) !== taskId) continue;
        if (item.providerThreadId == null) return;
        owners.add(item.providerThreadId);
      }
      if (owners.size !== 1) return;
      const providerThread = providerThreads.find(({ id }) => owners.has(id));
      if (providerThread?.providerSessionId == null) return;
      const task = providerThread.pendingBackgroundTasks?.find((task) => task.taskId === taskId);
      if (task !== undefined && task.kind !== "command" && task.kind !== "monitor") return;
      const session = Option.getOrUndefined(yield* sessions.get(providerThread.providerSessionId));
      if (session === undefined) return;
      if (session.stopTask === undefined) {
        return yield* new ForkCommandStopError({ reason: "unsupported" });
      }
      const stopTask = session
        .stopTask({ providerThread, taskId })
        .pipe(Effect.timeout("5 minutes"));
      yield* task !== undefined && waitsForCommand(task)
        ? whileToBeTold(threadId, Effect.andThen(stopTask, goOnWithout(threadId, task)))
        : stopTask;
    },
    Effect.mapError((cause) =>
      isStopError(cause) ? cause : new ForkCommandStopError({ reason: "failed", cause }),
    ),
  );

  // The app gets its answer in time, or goes away. The stop goes on, so that the agent is told.
  const stop: ForkCommandStops["Service"]["stop"] = (input) =>
    stopNow(input).pipe(
      Effect.forkIn(scope),
      Effect.flatMap(Fiber.join),
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => new ForkCommandStopError({ reason: "failed" }),
      }),
    );

  return ForkCommandStops.of({ stop });
});

export const layer = Layer.effect(ForkCommandStops, make);
