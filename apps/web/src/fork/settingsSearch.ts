import {
  ACCOUNTS_SEARCH_TERMS,
  WAITS_SEARCH_TERMS,
} from "@t3tools/client-runtime/fork/searchTerms";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const FORK_SETTINGS_SEARCH_ITEMS = [
  {
    id: "accounts",
    title: "Accounts",
    to: "/settings/accounts",
    searchTerms: [ACCOUNTS_SEARCH_TERMS],
  },
  {
    id: "waits",
    title: "When you don't answer",
    to: "/settings/threads",
    searchTerms: [WAITS_SEARCH_TERMS],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
