import { useAtomValue } from "@effect/atom-react";
import {
  environmentWriteFailure,
  type MatrixEnvironment,
  type RefusedWrite,
  writeToEnvironments,
} from "@t3tools/client-runtime/environment-matrix";
import { changeSettings } from "@t3tools/client-runtime/fork/settings";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkSettingsPatch } from "@t3tools/contracts/fork/settings";
import { useMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "../state/atom-registry";
import { useAtomCommand } from "../state/use-atom-command";
import { forkMachines } from "./machines";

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
    Dialog.alert(failure.title, failure.message);
    return false;
  };
}

/** The same for something that is done to a thread, which is on one machine. */
export function useWriteToMachine(environmentId: EnvironmentId) {
  const m = useMessages();
  return async (write: () => Promise<AtomCommandResult<unknown, unknown> | RefusedWrite>) => {
    const machines = appAtomRegistry
      .get(forkMachines.machinesAtom)
      .filter((machine) => machine.environmentId === environmentId);
    const [failure] = (await writeToEnvironments(machines, write)).failed;
    if (failure === undefined) return true;
    Dialog.alert("That did not work", failure.reason(m));
    return false;
  };
}

/** Changes the waits or the account lists on every machine that shares them. */
export function useChangeForkSettings() {
  const update = useAtomCommand(forkMachines.updateSettings, { reportFailure: false });
  const writeTo = useWriteToMachines();
  return (
    change: Pick<ForkSettingsPatch, "waits" | "accounts">,
    join?: ReadonlyArray<EnvironmentId>,
  ) => {
    const targets = changeSettings({
      machines: appAtomRegistry.get(forkMachines.machinesAtom),
      change,
      now: new Date().toISOString(),
      newGroup: uuidv4(),
      join,
    });
    return writeTo(targets, ({ copy }) => update(copy));
  };
}
