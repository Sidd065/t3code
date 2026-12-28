/** What the apps say about deleted threads, so that every device uses the same words. */
import { FORK_TRASH_DAYS, type ForkDeletedThread } from "@t3tools/contracts/fork/trash";

import type { TrashMachine } from "./machines.ts";
import { timeLeft } from "./timeLeft.ts";

/** The feature level of a server that keeps deleted threads for a while. */
export const TRASH_LEVEL = 3;

/** What the question before a deletion says, where T3 Code says that it is final. */
export const deletionNote = (count: number) =>
  count === 1
    ? `It goes to Recently deleted, where you can restore it for ${FORK_TRASH_DAYS} days.`
    : `They go to Recently deleted, where you can restore them for ${FORK_TRASH_DAYS} days.`;

export const DELETED_THREADS_LIST = {
  title: "Recently deleted",
  detail: `You can restore a thread for ${FORK_TRASH_DAYS} days. After that it is deleted for good.`,
  empty: {
    title: "No deleted threads",
    detail: `Threads you delete stay here for ${FORK_TRASH_DAYS} days and can be restored.`,
  },
};

const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

export const deletedText = ({ count }: { readonly count: number }) => `Deleted ${threads(count)}`;
export const restoredText = ({ count }: { readonly count: number }) => `Restored ${threads(count)}`;
export const NOT_RESTORED = "The thread was not restored";

/** Where a restored thread is now. */
export const restoredTo = ({ title, wasArchived }: ForkDeletedThread) =>
  wasArchived ? `“${title}” is back in the archive` : `“${title}” is back`;

/** What is asked before threads are gone for good. */
export const deleteForGoodQuestion = (deleted: ReadonlyArray<ForkDeletedThread>) =>
  deleted.length === 1
    ? {
        title: `Delete “${deleted[0]?.title}” for good?`,
        message: "It cannot be restored after that.",
      }
    : {
        title: `Delete ${threads(deleted.length)} for good?`,
        message: "They cannot be restored after that.",
      };

export const deletedTerms = (
  { deletedAt, endsAt }: ForkDeletedThread,
  now: number,
  ago: (iso: string) => string,
) => `Deleted ${ago(deletedAt)} · ${timeLeft(endsAt, now)}`;

/** The deleted threads of several machines in one list, the last one first. */
export const deletedThreads = (machines: ReadonlyArray<TrashMachine>) =>
  machines
    .flatMap((machine) => (machine.deleted ?? []).map((thread) => ({ machine, thread })))
    .sort((a, b) => Date.parse(b.thread.deletedAt) - Date.parse(a.thread.deletedAt));
