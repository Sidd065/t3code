import { useAtomValue } from "@effect/atom-react";
import {
  commandStopLabel,
  commandStopsOf,
  STOP_AND_CONTINUE,
} from "@t3tools/client-runtime/fork/commandStops";
import { BACKGROUND_WORK_STOP_RETRY_AFTER_MS } from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { useState } from "react";

import { InlineButton } from "../components/ui/button";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useThreadStructureValue } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { forkMachines, useWriteToMachine } from "./state";

function useStopLabel(
  thread: ScopedThreadRef,
  task: OrchestrationV2PendingBackgroundTask | undefined,
) {
  const canStop = useAtomValue(forkMachines.canStopCommandsAtom(thread.environmentId));
  const stops = useThreadStructureValue(thread, commandStopsOf);
  return canStop && task !== undefined ? commandStopLabel(stops, task) : null;
}

/** Whether a person can end what the agent waits for and let it continue without that. */
export const useOffersToContinue = (
  thread: ScopedThreadRef,
  task: OrchestrationV2PendingBackgroundTask | undefined,
) => useStopLabel(thread, task) === STOP_AND_CONTINUE;

/** Ends one background command, while everything else in the thread goes on. */
export function CommandStopButton({
  environmentId,
  threadId,
  task,
}: ScopedThreadRef & { readonly task: OrchestrationV2PendingBackgroundTask }) {
  const label = useStopLabel({ environmentId, threadId }, task);
  const stop = useAtomCommand(forkMachines.stopCommand, { reportFailure: false });
  const writeTo = useWriteToMachine(environmentId, "Problem while stopping the command");
  const [stopping, setStopping] = useState<{ readonly until: number | null } | null>(null);
  const isOver = useDeadlinePassed(stopping?.until ?? null);
  if (label === null) return null;

  const isStopping = stopping !== null && !isOver;
  const end = async () => {
    setStopping({ until: null });
    const input = { threadId, taskId: task.taskId };
    const worked = await writeTo(() => stop({ environmentId, input }));
    setStopping(worked ? { until: Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS } : null);
  };
  return (
    <InlineButton
      disabled={isStopping}
      aria-label={isStopping ? undefined : `${label}: ${task.description ?? task.command}`}
      onClick={() => void end()}
    >
      {isStopping ? "Stopping..." : label}
    </InlineButton>
  );
}
