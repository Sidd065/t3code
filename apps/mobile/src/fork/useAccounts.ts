import { useAtomValue } from "@effect/atom-react";
import type { ForkAccountPlace, ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { placeToCheck } from "@t3tools/client-runtime/fork/accountViews";
import { accountThreads } from "@t3tools/client-runtime/fork/moveThreads";
import type { ProviderInstanceMutation } from "@t3tools/contracts/providerInstance";
import { useState } from "react";

import { serverEnvironment } from "../state/server";
import { environmentThreadShells } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useWriteToMachines } from "./state";

export const useAccountThreads = (row: ForkAccountRow) =>
  accountThreads(useAtomValue(environmentThreadShells.threadShellsAtom), row);

/** Changes the account on every machine that has it. */
export function useChangeAccount(row: ForkAccountRow) {
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const writeTo = useWriteToMachines();
  return (mutation: (place: ForkAccountPlace) => ProviderInstanceMutation) =>
    writeTo(
      row.places.map((place) => ({ ...place.machine, place })),
      ({ environmentId, place }) =>
        mutate({ environmentId, input: { patch: {}, providerInstanceMutation: mutation(place) } }),
    );
}

/** Reads the limits of the account again. */
export function useCheckAccount(row: ForkAccountRow) {
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const [isChecking, setIsChecking] = useState(false);
  const { machine, needsMessage } = placeToCheck(row);
  const check = async () => {
    setIsChecking(true);
    await writeTo([machine], ({ environmentId }) =>
      refresh({
        environmentId,
        input: { instanceId: row.instanceId, limitsOnly: true, fresh: true },
      }),
    );
    setIsChecking(false);
  };
  return { isChecking, needsMessage, check };
}
