/** The entry of the thread menus that opens the dialog for another account. */
export const MOVE_ACCOUNT_ITEM = { id: "move-account", label: "Change account…" } as const;

export const MOVE_ACCOUNT_SEARCH_TERMS = ["switch account", "move", "claude", "codex", "model"];

export const moveAccountsItem = (count: number) => ({
  id: MOVE_ACCOUNT_ITEM.id,
  label: `Change account (${count})…`,
});
