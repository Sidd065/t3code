import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const FORK_SETTINGS_SEARCH_ITEMS = [
  {
    id: "accounts",
    title: "Accounts",
    to: "/settings/accounts",
    searchTerms: ["claude token codex limits week reset switch order used up subscription"],
  },
  {
    id: "waits",
    title: "When you don't answer",
    to: "/settings/threads",
    searchTerms: ["wait minutes question limit account used up background command timeout never"],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
