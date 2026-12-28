import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";

const GO_ON_MESSAGE_PREFIX = "message:fork-go-on:";

/** Whether the run is one with which a thread went on by itself. */
export const isOwnContinuation = (run: OrchestrationV2Run): boolean =>
  run.manualContinuationOfRunId !== undefined && run.userMessageId.startsWith(GO_ON_MESSAGE_PREFIX);

/** The run whose work this one goes on with, whoever continued it. */
export const continuedRunId = (run: OrchestrationV2Run): RunId | undefined =>
  run.manualContinuationOfRunId ??
  run.restartContinuationOfRunId ??
  run.usageLimitContinuationOfRunId;

/** What the agent reads as its thread goes on. One that cannot resume a turn has to be asked to. */
export const continuationNote = (
  run: OrchestrationV2Run,
  detail: string | undefined,
  canResume: boolean,
): string => {
  if (detail !== undefined) return detail;
  return isOwnContinuation(run) && !canResume
    ? "The turn before this one stopped before it was done."
    : "";
};
