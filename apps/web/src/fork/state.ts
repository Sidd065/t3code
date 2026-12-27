import { useAtomValue } from "@effect/atom-react";
import {
  environmentWriteFailure,
  type MatrixEnvironment,
  type RefusedWrite,
  writeToEnvironments,
} from "@t3tools/client-runtime/environment-matrix";
import { createForkMachineAtoms } from "@t3tools/client-runtime/fork/machines";
import { changeSettings } from "@t3tools/client-runtime/fork/settings";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkSettingsPatch } from "@t3tools/contracts/fork/settings";
import { useMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

export const forkMachines = createForkMachineAtoms(connectionAtomRuntime, {
  presentationsAtom: environmentPresentations.presentationsAtom,
  providersValueAtom: serverEnvironment.providersValueAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
});

export const useForkMachines = () => useAtomValue(forkMachines.machinesAtom);

/** Writes to all given machines at once, says where it failed, and whether it worked everywhere. */
export function useWriteToMachines() {
  const m = useMessages();
  return async <Machine extends MatrixEnvironment>(
    machines: ReadonlyArray<Machine>,
    write: (machine: Machine) => Promise<AtomCommandResult<unknown, unknown> | RefusedWrite>,
  ) => {
    const failure = environmentWriteFailure(await writeToEnvironments(machines, write), m);
    if (failure === null) return true;
    toastManager.add({ type: "error", title: failure.title, description: failure.message });
    return false;
  };
}

/** The same for a thread, which is on one machine. */
export function useWriteToMachine(environmentId: EnvironmentId) {
  const writeTo = useWriteToMachines();
  return (write: () => Promise<AtomCommandResult<unknown, unknown> | RefusedWrite>) =>
    writeTo(
      appAtomRegistry
        .get(forkMachines.machinesAtom)
        .filter((machine) => machine.environmentId === environmentId),
      write,
    );
}

/** Changes the waits or the account lists on every machine that shares them. */
export function useChangeForkSettings() {
  const update = useAtomCommand(forkMachines.updateSettings, { reportFailure: false });
  const writeTo = useWriteToMachines();
  return (
    change: Pick<ForkSettingsPatch, "waits" | "accounts">,
    join?: ReadonlyArray<EnvironmentId>,
  ) => {
    const machines = appAtomRegistry.get(forkMachines.machinesAtom);
    const copies = changeSettings({
      machines,
      change,
      now: new Date().toISOString(),
      newGroup: randomUUID(),
      ...(join === undefined ? {} : { join }),
    });
    const targets = copies.flatMap((copy) => {
      const machine = machines.find(({ environmentId }) => environmentId === copy.environmentId);
      return machine === undefined ? [] : [{ ...machine, copy }];
    });
    return writeTo(targets, ({ copy }) => update(copy));
  };
}
