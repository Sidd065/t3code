import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { createForkTexts } from "@t3tools/client-runtime/fork/texts";
import type { SavedTexts } from "@t3tools/client-runtime/fork/textSync";
import type { StorageValue } from "zustand/middleware";

import {
  composerDraftHasUserContent,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { createTabMergedStorage } from "../lib/storage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { threadFamilies } from "../state/threads";
import { forkMachines } from "./state";

const STORAGE_KEY = "agent-companion:texts:v1";

/** Edits of a queued message and pictures in an answer have keys that look like a thread's. */
const NO_THREAD = /^queued-edit:|:question-/;
const threadOf = (key: string) => (NO_THREAD.test(key) ? null : parseScopedThreadKey(key));

export const forkTexts = createForkTexts(
  connectionAtomRuntime,
  appAtomRegistry,
  {
    presentationsAtom: environmentPresentations.presentationsAtom,
    hasForkAtom: forkMachines.hasForkAtom,
    shellStateAtom: environmentShell.stateValueAtom,
    threadFamilies,
  },
  {
    threads: () =>
      Object.entries(useComposerDraftStore.getState().draftsByThreadKey).flatMap(([key, draft]) => {
        const thread = composerDraftHasUserContent(draft) ? threadOf(key) : null;
        return thread === null ? [] : [thread];
      }),
    read: (thread) => readComposerDraftPrompt(thread) ?? "",
    show: (thread, prompt) => useComposerDraftStore.getState().setPrompt(thread, prompt),
    subscribe: (listener) =>
      useComposerDraftStore.subscribe(
        ({ draftsByThreadKey: now }, { draftsByThreadKey: before }) => {
          if (now === before) return;
          for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
            if (now[key]?.prompt === before[key]?.prompt) continue;
            const thread = threadOf(key);
            if (thread !== null) listener(thread);
          }
        },
      ),
  },
);

export function startForkTexts() {
  const storage = createTabMergedStorage();
  const saved = storage.getItem(STORAGE_KEY) as StorageValue<Partial<SavedTexts>> | null;
  return forkTexts.start({
    saved: saved?.state ?? null,
    save: (texts) => storage.setItem(STORAGE_KEY, { state: { ...texts }, version: 1 }),
  });
}
