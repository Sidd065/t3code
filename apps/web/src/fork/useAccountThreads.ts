import { useAtomValue } from "@effect/atom-react";
import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import { environmentThreadShells } from "../state/threads";

/** The threads of the sidebar that run on the account, the ones used last first. */
export function useAccountThreads({
  instanceId,
  places,
}: Pick<ForkAccountRow, "instanceId" | "places">): ReadonlyArray<EnvironmentThreadShell> {
  const machines = new Set(places.map(({ machine }) => machine.environmentId));
  return useAtomValue(environmentThreadShells.threadShellsAtom)
    .filter(
      (thread) =>
        thread.modelSelection.instanceId === instanceId &&
        thread.archivedAt === null &&
        machines.has(thread.environmentId),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
