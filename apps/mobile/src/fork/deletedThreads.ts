import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  deletionNote,
  NOT_RESTORED,
  projectRemovalQuestion,
} from "@t3tools/client-runtime/fork/trash";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import { refreshArchivedThreadsForEnvironment } from "../features/archive/useArchivedThreadSnapshots";
import { showThreadUndoNotice } from "../features/home/thread-undo-notice";
import { appAtomRegistry } from "../state/atom-registry";
import { useAtomCommand } from "../state/use-atom-command";
import { forkMachines } from "./machines";
import { useActOnMachines } from "./state";

const keepsDeleted = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(forkMachines.keepsDeletedAtom(environmentId));

/** Side chats and helpers exist only inside their thread, so their deletion is final. */
export const canComeBack = ({ environmentId, lineage }: EnvironmentThreadShell) =>
  isListedThreadLineage(lineage) && keepsDeleted(environmentId);

/** What happens to deleted threads, or null where T3 Code is right that it is final. */
export function deletionText(threads: ReadonlyArray<EnvironmentThreadShell>) {
  if (!threads.every(canComeBack)) return null;
  const links = threads.flatMap(({ environmentId, id }) =>
    appAtomRegistry.get(forkMachines.threadLinksAtom({ environmentId, threadId: id })),
  );
  return deletionNote({
    count: threads.length,
    works: threads.some(({ runtime }) => threadRuntimeIsActive(runtime)),
    links: links.length,
    name: threads.map(({ title }) => `“${title}”`)[0],
  });
}

/** T3 Code's question before projects are removed, and what becomes of their deleted threads. */
export const askForProjects = (
  question: string,
  projects: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
) =>
  projectRemovalQuestion(
    question,
    projects.some(({ environmentId }) => keepsDeleted(environmentId)),
  );

/** Brings threads back, says where that failed, and whether it worked everywhere. */
export function useRestoreThreads() {
  const restore = useAtomCommand(forkMachines.restoreDeleted, { reportFailure: false });
  const actOn = useActOnMachines(NOT_RESTORED);
  return async (threads: ReadonlyArray<ScopedThreadRef>) => {
    const idsOn = (environmentId: EnvironmentId) =>
      threads.filter((it) => it.environmentId === environmentId).map(({ threadId }) => threadId);
    const machines = appAtomRegistry
      .get(forkMachines.machinesAtom)
      .filter(({ environmentId }) => idsOn(environmentId).length > 0);
    const isBack = await actOn(machines, ({ environmentId }) =>
      restore({ environmentId, input: { threadIds: idsOn(environmentId) } }),
    );
    for (const { environmentId } of machines) refreshArchivedThreadsForEnvironment(environmentId);
    return isBack;
  };
}

/** Offers Undo after a deletion, as T3 Code does after it settles threads. */
export function useOfferRestore() {
  const restore = useRestoreThreads();
  return (deleted: ReadonlyArray<EnvironmentThreadShell>, sequence: number) => {
    const threads = deleted
      .filter(canComeBack)
      .map(({ environmentId, id }) => ({ environmentId, threadId: id }));
    if (threads.length === 0) return;
    showThreadUndoNotice({
      action: "Deleted",
      count: threads.length,
      sequence,
      claim: ThreadUndo.begin("delete", threads.map(scopedThreadKey).join(" ")),
      undo: async () => void (await restore(threads)),
    });
  };
}
