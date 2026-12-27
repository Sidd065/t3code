import { useAtomValue } from "@effect/atom-react";
import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { accountThreads } from "@t3tools/client-runtime/fork/moveThreads";

import { environmentThreadShells } from "../state/threads";

export const useAccountThreads = (row: Pick<ForkAccountRow, "instanceId" | "places">) =>
  accountThreads(useAtomValue(environmentThreadShells.threadShellsAtom), row);
