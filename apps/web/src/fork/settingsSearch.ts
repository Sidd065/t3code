import {
  ACCOUNTS_SEARCH_TERMS,
  RECENTLY_DELETED_SEARCH_TERMS,
  SHARED_LINKS_SEARCH_TERMS,
  WAITS_SEARCH_TERMS,
} from "@t3tools/client-runtime/fork/searchTerms";
import { SHARED_LINKS_LIST } from "@t3tools/client-runtime/fork/shares";
import { RECENTLY_DELETED } from "@t3tools/client-runtime/fork/trash";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const SHARED_LINKS = {
  id: "shared-links",
  title: SHARED_LINKS_LIST.title,
  to: "/settings/access",
  searchTerms: [SHARED_LINKS_SEARCH_TERMS],
} as const satisfies SettingsSearchItem;

export const RECENTLY_DELETED_PAGE = {
  id: "recently-deleted",
  title: RECENTLY_DELETED.title,
  to: "/settings/deleted",
  searchTerms: [RECENTLY_DELETED_SEARCH_TERMS],
} as const satisfies SettingsSearchItem;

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
  SHARED_LINKS,
  RECENTLY_DELETED_PAGE,
] as const satisfies ReadonlyArray<SettingsSearchItem>;
