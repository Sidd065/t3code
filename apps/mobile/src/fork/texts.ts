import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createForkTexts } from "@t3tools/client-runtime/fork/texts";
import { useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentPresentations } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { threadFamilies } from "../state/threads";
import {
  composerDraftsAtom,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../state/use-composer-drafts";
import { forkMachines } from "./machines";

/** Drafts of new threads, edits of a queued message and answers have keys that look like a thread's. */
const NO_THREAD = /^(?:new-task|pending-task):|~queued-edit~|:question-/;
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
      Object.entries(appAtomRegistry.get(composerDraftsAtom)).flatMap(([key, draft]) => {
        const hasContent = draft.text.length > 0 || draft.attachments.length > 0;
        const thread = hasContent ? threadOf(key) : null;
        return thread === null ? [] : [thread];
      }),
    read: (thread) => getComposerDraftSnapshot(scopedThreadKey(thread)).text,
    show: (thread, text) => setComposerDraftText(scopedThreadKey(thread), text),
    subscribe: (listener) => {
      let before = appAtomRegistry.get(composerDraftsAtom);
      return appAtomRegistry.subscribe(composerDraftsAtom, (now) => {
        const last = before;
        before = now;
        for (const key of new Set([...Object.keys(last), ...Object.keys(now)])) {
          if (now[key]?.text === last[key]?.text) continue;
          const thread = threadOf(key);
          if (thread !== null) listener(thread);
        }
      });
    },
  },
);

/** The threads that an unsent message puts on top. The open one keeps the place it was opened at. */
export function useUnsentThreadKeys(openKey: string | null): ReadonlyArray<string> {
  const unsentKeys = useAtomValue(forkTexts.unsentThreadsAtom);
  const isUnsent = openKey !== null && unsentKeys.includes(openKey);
  const [opened, setOpened] = useState({ key: openKey, isOnTop: isUnsent });
  if (opened.key !== openKey || (opened.isOnTop && !isUnsent)) {
    setOpened({ key: openKey, isOnTop: isUnsent });
  }
  return opened.isOnTop ? unsentKeys : unsentKeys.filter((key) => key !== openKey);
}
