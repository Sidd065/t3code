import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { type AccountChoice, selectionForNewThread } from "@t3tools/shared/fork/accounts";
import * as Atom from "effect/reactivity/Atom";

import { forkMachines } from "./machines";

type AccountsInLine = Pick<AccountChoice, "lists" | "marks">;

const accountsInLineAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get): AccountsInLine | null => {
    const settings = environmentId === null ? null : get(forkMachines.settingsAtom(environmentId));
    return environmentId === null || settings === null
      ? null
      : { lists: settings.accounts, marks: get(forkMachines.marksAtom(environmentId)) };
  }).pipe(Atom.withLabel(`fork:accounts-in-line:${environmentId}`)),
);

/** The order in which the machine's accounts are used, or null on a server without the fork. */
export const useAccountsInLine = (environmentId: EnvironmentId | null) =>
  useAtomValue(accountsInLineAtom(environmentId));

/** Puts a new thread on the account that is next in line, unless the owner picked one for it. */
export function newThreadAccount({
  selection,
  isPickedByHand,
  inLine,
  projectId,
  config,
  now,
}: {
  readonly selection: ModelSelection | null;
  readonly isPickedByHand: boolean;
  readonly inLine: AccountsInLine | null;
  readonly projectId: ProjectId | null;
  readonly config: ServerConfig | null;
  readonly now: number;
}): ModelSelection | null {
  if (isPickedByHand || selection === null || inLine === null || config === null) return selection;
  const accounts = config.providers.filter(({ instanceId }) =>
    resolveProjectProviderInstanceEnabled(config.settings, projectId, instanceId),
  );
  return selectionForNewThread({ ...inLine, accounts, now }, selection);
}
