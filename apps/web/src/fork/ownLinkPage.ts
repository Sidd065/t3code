import { promptLinkAppPath } from "@t3tools/shared/promptLinks";

import { isElectron } from "../env";

/** T3 Code's hosted page offers to open a link in the app. Here the page of each machine does. */
export function ownLinkAppPath(href: string): string | null {
  const { origin } = window.location;
  const { href: link, pathname } = new URL(href, origin);
  const isLink = pathname === "/new" || pathname.startsWith("/threads/");
  return isLink && !isElectron ? promptLinkAppPath(link, origin) : null;
}
