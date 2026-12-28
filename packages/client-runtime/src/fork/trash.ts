/** What the apps say about deleted threads, so that every device uses the same words. */
import { FORK_TRASH_DAYS, type ForkDeletedThread } from "@t3tools/contracts/fork/trash";

import type { TrashMachine } from "./machines.ts";
import { timeLeft } from "./timeLeft.ts";

/** The feature level of a server that keeps deleted threads for a while. */
export const TRASH_LEVEL = 3;

/** What the question before a deletion says, where T3 Code says that it is final. */
export function deletionNote({
  count,
  works,
  links,
  name = "It",
}: {
  readonly count: number;
  readonly works: boolean;
  /** How many share links lead to these threads. */
  readonly links: number;
  readonly name?: string;
}) {
  const [stays, stops, rests] =
    count === 1
      ? [
          `${name} goes to Recently deleted, where you can restore it for ${FORK_TRASH_DAYS} days.`,
          "What its agent is doing now is stopped.",
          `Its share ${links === 1 ? "link stops" : "links stop"} working until you restore it.`,
        ]
      : [
          `They go to Recently deleted, where you can restore them for ${FORK_TRASH_DAYS} days.`,
          "What their agents are doing now is stopped.",
          "Their share links stop working until you restore them.",
        ];
  return [stays, ...(works ? [stops] : []), ...(links === 0 ? [] : [rests])].join(" ");
}

/** T3 Code's question before a project is removed names its threads, and the archived ones. */
export const projectRemovalQuestion = (question: string, keepsDeleted: boolean) =>
  keepsDeleted
    ? `${question}\nIts threads in Recently deleted are deleted for good too.`
    : question;

/** The page with all that can come back. */
export const RECENTLY_DELETED = {
  title: "Recently deleted",
  empty: {
    title: "Nothing deleted",
    detail: `Threads and files you delete stay here for ${FORK_TRASH_DAYS} days and can be restored.`,
  },
  threads: {
    title: "Threads",
    detail: `You can restore a thread for ${FORK_TRASH_DAYS} days. After that it is deleted for good.`,
  },
  files: {
    title: "Files",
    detail: `What you deleted or replaced in the file list. After ${FORK_TRASH_DAYS} days it is deleted for good.`,
  },
};

const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

export const deletedText = ({ count }: { readonly count: number }) => `Deleted ${threads(count)}`;
/** The same as short as the phone says it of one thread. */
export const deletedNotice = (count: number) =>
  count === 1 ? "Deleted thread" : deletedText({ count });
export const restoredText = ({ count }: { readonly count: number }) => `Restored ${threads(count)}`;
export const NOT_RESTORED = "Not restored";
export const NOT_DELETED = "Not deleted";
/** Follows what the phone says of an archived thread, because it cannot tell the two apart. */
export const IF_IT_WAS_DELETED =
  "If it was deleted, restore it from Recently deleted in the settings.";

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
