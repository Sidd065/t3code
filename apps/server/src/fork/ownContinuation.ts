import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";

const GO_ON_MESSAGE_PREFIX = "message:fork-go-on:";

/** Whether the run is one with which a thread went on by itself. */
export const isOwnContinuation = (run: OrchestrationV2Run): boolean =>
  run.manualContinuationOfRunId !== undefined && run.userMessageId.startsWith(GO_ON_MESSAGE_PREFIX);
