import { useAtomValue } from "@effect/atom-react";
import { type DividedThreads, unsentFirst } from "@t3tools/client-runtime/fork/unsentFirst";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useState } from "react";

import { forkTexts } from "./texts";

type Partition = DividedThreads<EnvironmentThreadShell> & {
  readonly draggableThreadKeys: ReadonlySet<string>;
};

/** Puts threads with an unsent message on top. The open one keeps the place it was opened at. */
export function useUnsentFirst<P extends Partition>(openKey: string | null, partition: P) {
  const unsentKeys = useAtomValue(forkTexts.unsentThreadsAtom);
  const isUnsent = openKey !== null && unsentKeys.includes(openKey);
  const [opened, setOpened] = useState({ key: openKey, isOnTop: isUnsent });
  if (opened.key !== openKey || (opened.isOnTop && !isUnsent)) {
    setOpened({ key: openKey, isOnTop: isUnsent });
  }
  const keys = opened.isOnTop ? unsentKeys : unsentKeys.filter((key) => key !== openKey);
  return {
    ...unsentFirst<EnvironmentThreadShell, P>(partition, keys),
    // Their order is not the owner's to change, so nothing can be dropped between them.
    draggableThreadKeys: new Set(
      [...partition.draggableThreadKeys].filter((key) => !keys.includes(key)),
    ),
  };
}

/** The line that T3 Code draws below the drafts of new threads. */
export const UnsentDivider = () => (
  <li aria-hidden className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60" />
);
