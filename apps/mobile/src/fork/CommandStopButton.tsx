import { useAtomValue } from "@effect/atom-react";
import { commandStopLabel, commandStopsOf } from "@t3tools/client-runtime/fork/commandStops";
import { BACKGROUND_WORK_STOP_RETRY_AFTER_MS } from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { useState } from "react";
import { Pressable } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { useDeadlinePassed } from "../lib/clock";
import { useAtomCommand } from "../state/use-atom-command";
import { useThreadStructureValue } from "../state/use-thread-detail";
import { forkMachines } from "./machines";
import { useWriteToMachine } from "./state";

/** Ends one background command, while everything else in the thread goes on. */
export function CommandStopButton({
  environmentId,
  threadId,
  task,
}: ScopedThreadRef & { readonly task: OrchestrationV2PendingBackgroundTask }) {
  const canStop = useAtomValue(forkMachines.canStopCommandsAtom(environmentId));
  const stops = useThreadStructureValue({ environmentId, threadId }, commandStopsOf);
  const stop = useAtomCommand(forkMachines.stopCommand, { reportFailure: false });
  const writeTo = useWriteToMachine(environmentId, "Problem while stopping the command");
  const [stopping, setStopping] = useState<{ readonly until: number | null } | null>(null);
  const isOver = useDeadlinePassed(stopping?.until ?? null);
  const label = canStop ? commandStopLabel(stops, task) : null;
  if (label === null) return null;

  const isStopping = stopping !== null && !isOver;
  const end = async () => {
    setStopping({ until: null });
    const input = { threadId, taskId: task.taskId };
    const worked = await writeTo(() => stop({ environmentId, input }));
    setStopping(worked ? { until: Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS } : null);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isStopping ? undefined : `${label}: ${task.description ?? task.command}`}
      disabled={isStopping}
      hitSlop={8}
      onPress={() => void end()}
      className="self-end rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-40"
    >
      <Text className="font-t3-medium text-xs text-foreground">
        {isStopping ? "Stopping..." : label}
      </Text>
    </Pressable>
  );
}
