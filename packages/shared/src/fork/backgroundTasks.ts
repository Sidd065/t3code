/** What the background work that an agent lists means for the thread. */
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

import { isPullRequestWatchTask } from "../orchestrationV2PendingBackgroundWork.ts";

/** Claude Code brings a job that its agent scheduled back together with the conversation. */
export const isScheduledJob = (taskId: string | undefined): boolean =>
  taskId?.startsWith("claude-session-cron:") === true;

/**
 * Whether the thread's agent runs it, so that it ends with the agent. A timer only waits, and a
 * delegated thread or a watched pull request does not need this agent.
 */
export const isRunningTask = (task: Pick<OrchestrationV2PendingBackgroundTask, "taskId">) =>
  !isScheduledJob(task.taskId) &&
  task.taskId !== "claude-scheduled-wakeup" &&
  !task.taskId.startsWith("node:delegated-task:") &&
  !isPullRequestWatchTask(task);

export const hasRunningTask = ({
  pendingBackgroundTasks = [],
}: Pick<OrchestrationV2ThreadShell, "pendingBackgroundTasks">): boolean =>
  pendingBackgroundTasks.some(isRunningTask);
