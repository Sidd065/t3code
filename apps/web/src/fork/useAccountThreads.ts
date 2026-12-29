import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { accountThreads } from "@t3tools/client-runtime/fork/moveThreads";
import { createAllThreadsAtom } from "@t3tools/client-runtime/fork/olderThreads";

import { environmentPresentations } from "../state/presentation";
import { environmentThreadShells, olderSettledThreads, threadFamilies } from "../state/threads";

const allThreadsAtom = createAllThreadsAtom({
  presentationsAtom: environmentPresentations.presentationsAtom,
  threadFamilies,
  olderSettledThreads,
});

export function useAccountThreads(row: Pick<ForkAccountRow, "instanceId" | "places">) {
  useAtomMount(allThreadsAtom);
  return accountThreads(useAtomValue(environmentThreadShells.threadShellsAtom), row);
}
