import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

/** The threads whose note is open above the message field, by their scoped keys. */
export const useOpenNotes = create<{
  readonly open: ReadonlySet<string>;
  /** The one that was opened just now, and gets the cursor. */
  readonly focus: string | null;
}>(() => ({ open: new Set(), focus: null }));

export const openNote = (thread: ScopedThreadRef) => {
  const key = scopedThreadKey(thread);
  useOpenNotes.setState(({ open }) => ({ open: new Set([...open, key]), focus: key }));
};

export const closeNote = (thread: ScopedThreadRef) => {
  const key = scopedThreadKey(thread);
  useOpenNotes.setState(({ open }) => ({
    open: new Set([...open].filter((other) => other !== key)),
  }));
};
