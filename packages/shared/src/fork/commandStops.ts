import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

/** Whether the agent of the thread waits for it. A helper agent hears of the end of its own by itself. */
export const waitsForCommand = ({
  awaited,
  parentTaskId,
}: Pick<OrchestrationV2PendingBackgroundTask, "awaited" | "parentTaskId">): boolean =>
  awaited === true && parentTaskId === undefined;

const GOES_ON_AFTER: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "preparing",
  "running",
  "starting",
  "waiting",
]);

/** After a turn that failed or was stopped, something else decides when the thread goes on. */
export const goesOnAfter = ({ status }: Pick<OrchestrationV2Run, "status">): boolean =>
  GOES_ON_AFTER.has(status);
