/**
 * A thread that stopped and goes on by itself is not done. Whoever waits for it, such as another
 * agent, waits for the run that goes on, as T3 Code does for a run that a restart cut off.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ForkFollowUp from "./ForkFollowUp.ts";
import { isOwnContinuation } from "./ownContinuation.ts";

type WaitForThread = ThreadManagement.ThreadManagementServiceShape["waitForThread"];

/** The run that goes on is among these, however long the thread is. */
const RECENT_RUNS = 40;
/** The owner can stop the thread meanwhile, which only a new question shows. */
const ASK_AGAIN_MS = 60_000;

export const make = Effect.fnUntraced(function* (
  orchestrator: Pick<
    Orchestrator.OrchestratorV2["Service"],
    "getThreadEventSequence" | "getThreadRecords" | "streamStoredEventsFrom"
  >,
) {
  const goesOnByItself = yield* ForkFollowUp.goesOnByItself;

  /** The run that goes on, "later" when `endsAt` came first, or null when the failure is the end. */
  const whatFollows = Effect.fnUntraced(function* (
    threadId: ThreadId,
    failed: OrchestrationV2Run,
    endsAt: number,
  ) {
    while (true) {
      const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
      // Asked before the look at the runs, so a run that starts in between is found.
      const goesOn = yield* goesOnByItself(failed);
      const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
        latestRunLimit: RECENT_RUNS,
      });
      const next = runs.find(
        (run) => run.manualContinuationOfRunId === failed.id && isOwnContinuation(run),
      );
      if (next !== undefined) return next;
      if (!goesOn) return null;
      const left = endsAt - (yield* Clock.currentTimeMillis);
      if (left <= 0) return "later" as const;
      yield* orchestrator
        .streamStoredEventsFrom({ threadId, afterSequence, eventType: "run.created" })
        .pipe(Stream.runHead, Effect.timeoutOption(Math.min(left, ASK_AGAIN_MS)));
    }
  });

  return (wait: WaitForThread): WaitForThread =>
    Effect.fn("fork.waitForThread")(function* (input) {
      const endsAt = (yield* Clock.currentTimeMillis) + input.timeoutMs;
      let result = yield* wait(input);
      while (
        result.run?.status === "failed" &&
        !result.timedOut &&
        result.pendingQuestionRequestIds === undefined
      ) {
        const failed = result.run;
        const next = yield* whatFollows(input.threadId, failed, endsAt).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("fork.continuation-not-read", { cause }).pipe(Effect.as(null)),
          ),
        );
        if (next === null) break;
        if (next === "later") {
          return { ...result, run: { ...failed, status: "queued" }, timedOut: true };
        }
        result = yield* wait({
          ...input,
          ...(input.runId === undefined ? {} : { runId: next.id }),
          timeoutMs: Math.max(1, endsAt - (yield* Clock.currentTimeMillis)),
        });
      }
      return result;
    });
});
