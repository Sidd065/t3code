import { createForkMachineAtoms } from "@t3tools/client-runtime/fork/machines";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";

export const forkMachines = createForkMachineAtoms(connectionAtomRuntime, {
  presentationsAtom: environmentPresentations.presentationsAtom,
  providersValueAtom: serverEnvironment.providersValueAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
});
