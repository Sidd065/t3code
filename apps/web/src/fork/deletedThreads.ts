import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  deletionNote,
  NOT_RESTORED,
  projectRemovalQuestion,
} from "@t3tools/client-runtime/fork/trash";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { type AtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { useRouter } from "@tanstack/react-router";

import { useComposerDraftStore } from "../composerDraftStore";
import { showThreadUndoNotice } from "../hooks/showThreadUndoNotice";
import { refreshArchivedThreadsForEnvironment } from "../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, waitForThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { forkMachines } from "./state";

const keepsDeleted = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(forkMachines.keepsDeletedAtom(environmentId));

/** Its worktree and all that this browser has of it stay, so T3 Code need not clean up. */
export function canComeBack(thread: ScopedThreadRef) {
  if (!keepsDeleted(thread.environmentId)) return false;
  const shell = readThreadShell(thread);
  // Side chats and helpers exist only inside their thread.
  return shell === null || isListedThreadLineage(shell.lineage);
}

/** The unsent message of a thread that is gone for good, with what is attached to it. */
export function dropDraft(thread: ScopedThreadRef) {
  releaseComposerDraftUploads(thread);
  useComposerDraftStore.getState().clearDraftThread(thread);
}

/** What happens to deleted threads, or null where T3 Code is right that it is final. */
export function deletionText(threads: ReadonlyArray<ScopedThreadRef>) {
  if (!threads.every(canComeBack)) return null;
  const links = threads.flatMap((it) => appAtomRegistry.get(forkMachines.threadLinksAtom(it)));
  const works = threads.some((it) => threadRuntimeIsActive(readThreadShell(it)?.runtime));
  return deletionNote({ count: threads.length, works, links: links.length });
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
