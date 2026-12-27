import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MoveThreadsRequest } from "@t3tools/client-runtime/fork/moveThreads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../state/atom-registry";

// These open from lists, menus and threads alike, so no screen of T3 Code has to hold them.

export interface NoteSheetRequest {
  readonly thread: ScopedThreadRef;
  /** The message that an insertion goes to. */
  readonly draftKey: string;
}

export const noteSheetAtom = Atom.make<NoteSheetRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:note-sheet"),
);

export const openNote = (thread: ScopedThreadRef, draftKey = scopedThreadKey(thread)) =>
  appAtomRegistry.set(noteSheetAtom, { thread, draftKey });

export const moveSheetAtom = Atom.make<MoveThreadsRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:move-sheet"),
);

export const openMoveThreads = (request: MoveThreadsRequest) =>
  appAtomRegistry.set(moveSheetAtom, request);
