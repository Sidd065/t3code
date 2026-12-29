import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  deriveThreadPendingBackgroundTasks,
  shellPendingBackgroundTasks,
} from "@t3tools/client-runtime/state/thread-execution";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useThreadStructureValue } from "../state/use-thread-detail";

const selectTasks = (structure: ThreadStructure | null) =>
  deriveThreadPendingBackgroundTasks(structure);

/** The thread list leaves background work out while a turn runs; the open conversation has it. */
export function useBackgroundTasks(
  thread: ScopedThreadRef | null,
  shell: EnvironmentThreadShell | null,
) {
  const listed = shellPendingBackgroundTasks(shell);
  const duringTurn = useThreadStructureValue(listed === null ? thread : null, selectTasks);
  return listed ?? duringTurn;
}
