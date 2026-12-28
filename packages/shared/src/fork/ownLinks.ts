/**
 * T3 Code's links to threads and prompts go through its hosted app. Here they lead to the machine
 * itself, and its web page offers to open them in the installed app.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Where a link to this machine starts, or to any of them for null. Null if no address is known. */
export type LinkOrigins = (environmentId: EnvironmentId | null) => string | null;

let origins: LinkOrigins = () => null;

/** Web and phone know the addresses. A server does not, and keeps the origin that T3 Code gives. */
export function setLinkOrigins(next: LinkOrigins): void {
  origins = next;
}

export const linkOrigin: LinkOrigins = (environmentId) => origins(environmentId);

// An environment's id is a UUID, so these links are known without a list of all addresses.
const SITE = String.raw`https?:\/\/[^\s/<>()[\]"'\\|\`]+\/threads\/`;
const ENVIRONMENT = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/** A link to a thread, up to the slash before the thread's id. */
export const OWN_THREAD_LINK_START = SITE + ENVIRONMENT;
const OWN_THREAD_LINK = new RegExp(`${OWN_THREAD_LINK_START}/`);
const SITE_OF_OWN_THREAD_LINK = new RegExp(`^${SITE}(?=${ENVIRONMENT}/)`);

export const hasOwnThreadLink = (markdown: string): boolean =>
  markdown.includes("/threads/") && OWN_THREAD_LINK.test(markdown);

/** What follows `/threads/`. Null for a link to anything else. */
export function ownThreadLinkPath(href: string): string | null {
  const site = SITE_OF_OWN_THREAD_LINK.exec(href)?.[0];
  return site === undefined ? null : href.slice(site.length);
}
