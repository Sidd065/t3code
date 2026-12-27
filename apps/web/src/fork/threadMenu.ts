import type { ContextMenuItem } from "@t3tools/contracts/ipc";

const ITEMS = [
  { id: "notes", label: "Notes", icon: "sticky-note" },
  { id: "move-account", label: "Change account…", icon: "user-plus" },
] as const;

export type ForkThreadAction = (typeof ITEMS)[number]["id"];

export const FORK_THREAD_ITEMS: ReadonlyArray<ContextMenuItem<ForkThreadAction>> = ITEMS;

/** The menu of a row in the sidebar has no icons. */
export const FORK_ROW_ITEMS: ReadonlyArray<ContextMenuItem<ForkThreadAction>> = ITEMS.map(
  ({ id, label }) => ({ id, label }),
);

export const FORK_SEARCH_TERMS: Record<ForkThreadAction, ReadonlyArray<string>> = {
  notes: ["write", "reminder", "to-do", "todo", "next step"],
  "move-account": ["switch account", "move", "claude", "codex", "model"],
};

export const moveAccountsItem = (count: number) => ({
  id: "move-account" as const,
  label: `Change account (${count})…`,
});
