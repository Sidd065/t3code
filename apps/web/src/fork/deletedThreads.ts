import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { deletionNote, NOT_RESTORED } from "@t3tools/client-runtime/fork/trash";
import { type AtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { useRouter } from "@tanstack/react-router";

import { showThreadUndoNotice } from "../hooks/showThreadUndoNotice";
import { refreshArchivedThreadsForEnvironment } from "../lib/archivedThreadsState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, waitForThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { forkMachines } from "./state";

/** Its worktree stays with it, so T3 Code need not ask about that. */
export function canComeBack(thread: ScopedThreadRef) {
  if (!appAtomRegistry.get(forkMachines.keepsDeletedAtom(thread.environmentId))) return false;
  const shell = readThreadShell(thread);
  // Side chats and helpers exist only inside their thread.
  return shell === null || isListedThreadLineage(shell.lineage);
}

/** What happens to deleted threads, or null where T3 Code is right that it is final. */
export function deletionText(threads: ReadonlyArray<ScopedThreadRef>) {
  if (!threads.every(canComeBack)) return null;
  const links = threads.flatMap((it) => appAtomRegistry.get(forkMachines.threadLinksAtom(it)));
  return deletionNote({ count: threads.length, links: links.length });
}

/** Offers Undo after a deletion, as T3 Code does after it archives a thread. */
export function useUndoableDeletion<
  Target extends {
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly input: { readonly threadId: ThreadId };
  },
  A,
  E,
>(deleteThread: (target: Target) => Promise<AtomCommandResult<A, E>>) {
  const router = useRouter();
  const restore = useAtomCommand(forkMachines.restoreDeleted, { reportFailure: false });
  return async (target: Target): Promise<AtomCommandResult<A, E>> => {
    const { environmentId, input } = target;
    const thread = { environmentId, threadId: input.threadId };
    if (!canComeBack(thread)) return deleteThread(target);
    const open = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    const wasOpen = open !== null && scopedThreadKey(open) === scopedThreadKey(thread);
    const claim = ThreadUndo.begin("delete", scopedThreadKey(thread));
    const result = await deleteThread(target);
    if (result._tag === "Failure") {
      claim.finish();
      return result;
    }
    const undo = async () => {
      const pageBefore = router.state.location.href;
      const restored = await restore({ environmentId, input: { threadIds: [thread.threadId] } });
      if (restored._tag === "Failure") return restored;
      refreshArchivedThreadsForEnvironment(environmentId);
      if (!wasOpen || !(await waitForThreadShell(thread))) return restored;
      if (router.state.location.href !== pageBefore) return restored;
      return settlePromise(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(thread),
        }),
      );
    };
    showThreadUndoNotice({ action: "Deleted", claim, undo, failureTitle: NOT_RESTORED });
    return result;
  };
}
