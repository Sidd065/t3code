import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { deletionNote, NOT_RESTORED } from "@t3tools/client-runtime/fork/trash";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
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

/** Side chats and helpers exist only inside their thread, so their deletion is final. */
const canComeBack = ({ environmentId, lineage }: EnvironmentThreadShell) =>
  isListedThreadLineage(lineage) &&
  appAtomRegistry.get(forkMachines.keepsDeletedAtom(environmentId));

/** What happens to deleted threads, or null where T3 Code is right that it is final. */
export function deletionText(threads: ReadonlyArray<EnvironmentThreadShell>) {
  if (!threads.every(canComeBack)) return null;
  const links = threads.flatMap(({ environmentId, id }) =>
    appAtomRegistry.get(forkMachines.threadLinksAtom({ environmentId, threadId: id })),
  );
  const names = threads.map(({ title }) => `“${title}”`);
  return deletionNote({ count: threads.length, links: links.length, name: names[0] });
}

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
