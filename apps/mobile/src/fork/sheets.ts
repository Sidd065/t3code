import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MoveThreadsRequest } from "@t3tools/client-runtime/fork/moveThreads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../state/atom-registry";
import { forkMachines } from "./machines";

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

export const shareSheetAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:share-sheet"),
);

/** Says whether it opened. A machine without the fork has T3 Code's own page for guests. */
export function openShare(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  if (!appAtomRegistry.get(forkMachines.canShareAtom(environmentId))) return false;
  appAtomRegistry.set(shareSheetAtom, { environmentId, threadId });
  return true;
}
