/** Stopping one background command of an agent, as web and phone offer it. */
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { goesOnAfter, waitsForCommand } from "@t3tools/shared/fork/commandStops";

import type { ThreadStructure } from "../state/models.ts";

/** The feature level of a server that stops one command. */
export const COMMAND_STOPS_LEVEL = 5;

/** The agents that can end one background command and leave the rest alone. */
const COMMAND_STOP_DRIVERS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "cursor",
  "githubCopilot",
  "opencode",
]);

/**
 * What a person can do with a command of the thread: nothing, end it, or also let an agent that
 * waits for it continue. A server sends no agent on whose turn failed or was stopped.
 */
export type CommandStops = "none" | "stop" | "continue";

export function commandStopsOf(structure: ThreadStructure | null): CommandStops {
  if (structure === null) return "none";
  const { activeProviderThreadId } = structure.thread;
  const agent = structure.providerThreads.find(({ id }) => id === activeProviderThreadId);
  if (agent === undefined || !COMMAND_STOP_DRIVERS.has(agent.driver)) return "none";
  const latest = structure.runs.findLast(
    ({ status, startedAt, restartContinuationOfRunId }) =>
      status !== "queued" &&
      (status !== "cancelled" || startedAt !== null || restartContinuationOfRunId !== undefined),
  );
  return latest !== undefined && goesOnAfter(latest) ? "continue" : "stop";
}

export const STOP_AND_CONTINUE = "Stop and continue";

/** Claude Code lists its scheduled jobs as commands, but only the agent itself can end one. */
const isScheduledJob = (taskId: string) => taskId.startsWith("claude-session-cron:");

/** What the button for this command says, or null for no button. */
export function commandStopLabel(stops: CommandStops, task: OrchestrationV2PendingBackgroundTask) {
  const isCommand = task.kind === "command" || task.kind === "monitor";
  if (stops === "none" || !isCommand || isScheduledJob(task.taskId)) return null;
  return stops === "continue" && waitsForCommand(task) ? STOP_AND_CONTINUE : "Stop";
}
