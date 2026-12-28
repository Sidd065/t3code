import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";

const GO_ON_MESSAGE_PREFIX = "message:fork-go-on:";

/** Whether the run is one with which a thread went on by itself. */
export const isOwnContinuation = (run: OrchestrationV2Run): boolean =>
  run.manualContinuationOfRunId !== undefined && run.userMessageId.startsWith(GO_ON_MESSAGE_PREFIX);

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
