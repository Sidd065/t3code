import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { AppBarMenuItem } from "../components/ui/AppBar.types";
import { forkMachines } from "./machines";
import { openMoveThreads, openNote, openShare } from "./sheets";

const ITEMS = [
  { id: "fork:notes", title: "Notes", icon: "text.alignleft" },
  { id: "fork:account", title: "Change account…", icon: "arrow.left.arrow.right" },
] as const;

const actions: Record<(typeof ITEMS)[number]["id"], (thread: EnvironmentThreadShell) => void> = {
  "fork:notes": (thread) => openNote(scopeThreadRef(thread.environmentId, thread.id)),
  "fork:account": (thread) => openMoveThreads({ type: "threads", threads: [thread] }),
};

/** The fork's entries in the menu of a row in the thread list. */
export const FORK_ROW_ITEMS = ITEMS.map(({ id, title, icon }) => ({ id, title, image: icon }));

export function onForkRowAction(id: string, thread: EnvironmentThreadShell) {
  if (id in actions) actions[id as keyof typeof actions](thread);
}

/**
 * The same in the menu behind the title of an open thread. The list has T3 Code's own entry for
 * guests, which this menu lacks.
 */
export function useForkTitleItems(environmentId: EnvironmentId) {
  const canShare = useAtomValue(forkMachines.canShareAtom(environmentId));
  return (thread: EnvironmentThreadShell): AppBarMenuItem[] => [
    ...ITEMS.map((item) => ({ ...item, onPress: () => actions[item.id](thread) })),
    ...(canShare
      ? [
          {
            id: "fork:share",
            title: "Share with guest…",
            icon: "person.badge.plus" as const,
            onPress: () => void openShare(environmentId, thread.id),
          },
        ]
      : []),
  ];
}

type Threads = ReadonlyArray<EnvironmentThreadShell>;

/** The entry for all threads that were picked in the list. */
export const forkSelectionItems = ({ length }: Threads) =>
  length === 0
    ? []
    : [
        {
          id: "fork:account",
          title: `Change account (${length})…`,
          image: "arrow.left.arrow.right",
        },
      ];

/** Says whether the entry was one of the fork. */
export function onForkSelectionAction(id: string, threads: Threads): boolean {
  if (id !== "fork:account") return false;
  openMoveThreads({ type: "threads", threads });
  return true;
}
