import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { selectionForNewThread } from "@t3tools/shared/fork/accounts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { useLayoutEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { forkMachines } from "./state";

/** What a draft was set to before another provider stood in, for when that has room again. */
const beforeStandIn = new Map<
  DraftId,
  { readonly meant: ModelSelection; readonly standIn: ModelSelection }
>();

/** Keeps the draft of a new thread on the account that is next in line. */
export function useNewThreadAccount({
  draftId,
  environmentId,
  projectId,
  selection,
  isPickedByHand,
  providers,
  settings,
}: {
  /** Null for a thread that a server knows already. */
  readonly draftId: DraftId | null;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly selection: ModelSelection | undefined;
  readonly isPickedByHand: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
}) {
  const lists = useAtomValue(forkMachines.settingsAtom(environmentId))?.accounts;
  const marks = useAtomValue(forkMachines.marksAtom(environmentId));
  const setModelSelection = useComposerDraftStore((store) => store.setModelSelection);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the machine says when an account is used up, and everything that reads the draft has to follow
  useLayoutEffect(() => {
    if (draftId === null || isPickedByHand || lists === undefined || selection === undefined) {
      return;
    }
    const before = beforeStandIn.get(draftId);
    const meant =
      before !== undefined && modelSelectionsEqual(before.standIn, selection)
        ? before.meant
        : selection;
    const accounts = providers.filter(({ instanceId }) =>
      resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
    );
    const next = selectionForNewThread({ accounts, lists, marks, now: Date.now() }, meant);
    if (modelSelectionsEqual(next, selection)) return;
    if (next.model === meant.model) beforeStandIn.delete(draftId);
    else beforeStandIn.set(draftId, { meant, standIn: next });
    setModelSelection(draftId, next, { replaceOptions: true });
  }, [
    draftId,
    isPickedByHand,
    lists,
    marks,
    projectId,
    providers,
    selection,
    setModelSelection,
    settings,
  ]);
}
