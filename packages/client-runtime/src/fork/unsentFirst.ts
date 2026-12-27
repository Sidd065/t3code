/** Threads in which something waits to be sent stand above all others in a thread list. */
import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { ThreadListPartition, ThreadListSection } from "../state/threadList.ts";

const SECTIONS = {
  pinnedThreads: "pinned",
  activeThreads: "active",
  workingThreads: "working",
  snoozedThreads: "snoozed",
  settledThreads: "settled",
} as const satisfies Partial<Record<keyof ThreadListPartition<unknown>, ThreadListSection>>;
type SectionList = keyof typeof SECTIONS;
const LISTS = Object.keys(SECTIONS) as ReadonlyArray<SectionList>;
export type DividedThreads<T> = Readonly<Record<SectionList, ReadonlyArray<T>>>;

export interface UnsentThread<T> {
  readonly thread: T;
  /** Where it stands when nothing waits in it. */
  readonly section: ThreadListSection;
}

/** The other lists stay the same arrays, because the apps draw a list again when it changes. */
export function unsentFirst<
  T extends Pick<EnvironmentThreadShell, "environmentId" | "id">,
  P extends DividedThreads<T>,
>(
  partition: P & DividedThreads<T>,
  unsentKeys: ReadonlyArray<string>,
): P & { readonly unsentThreads: ReadonlyArray<UnsentThread<T>> } {
  const waiting = new Set(unsentKeys);
  const found = new Map<string, UnsentThread<T>>();
  const lists: Partial<Record<SectionList, ReadonlyArray<T>>> = {};
  for (const name of waiting.size === 0 ? [] : LISTS) {
    const rest = partition[name].filter((thread) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      if (waiting.has(key)) found.set(key, { thread, section: SECTIONS[name] });
      return !waiting.has(key);
    });
    if (rest.length < partition[name].length) lists[name] = rest;
  }
  return {
    ...partition,
    ...lists,
    unsentThreads: unsentKeys.flatMap((key) => found.get(key) ?? []),
  };
}
