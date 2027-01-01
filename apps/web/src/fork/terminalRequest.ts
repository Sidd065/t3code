import { useAtomValue } from "@effect/atom-react";
import { forkMachines } from "./state";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

export const terminalsLabel = "Terminals";
export const terminalHere = { id: "fork-terminal-here", label: "Open terminal here…" };
export interface TerminalLocation {
  environmentId: EnvironmentId;
  cwd: string;
}
export const useTerminalRequest = create<{ location: TerminalLocation | null | undefined }>(() => ({
  location: undefined,
}));
export function openTerminals(location: TerminalLocation | null = null) {
  useTerminalRequest.setState({ location });
}
export const hideTerminals = () => useTerminalRequest.setState({ location: undefined });

export function useTerminalCreation(environmentId: EnvironmentId) {
  const level = useAtomValue(forkMachines.levelAtom(environmentId));
  const allowed = useAtomValue(forkMachines.createTerminal.permissionAtom(environmentId));
  return level >= 7 && allowed;
}
