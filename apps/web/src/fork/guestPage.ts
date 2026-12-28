/** What a guest reads on a link of the fork. Null: what T3 Code says on its own links fits. */
import { shareTimeLeft } from "@t3tools/client-runtime/fork/shares";
import type { ForkShareRights } from "@t3tools/contracts/fork/shares";
import { rightsOfShareId, SHARE_WITHOUT_END } from "@t3tools/shared/fork/shares";

const DAY_MS = 24 * 60 * 60_000;

const rightsOf = (shareId: string | null) => (shareId === null ? null : rightsOfShareId(shareId));

export function joinNote(shareId: string | null): string | null {
  switch (rightsOf(shareId)) {
    case "read":
      return "The owner sees your name.";
    case "direct":
      return "The owner sees your name. What you write goes straight to the agent.";
    default:
      return null;
  }
}

/** Such a link works in many browsers, so another one is no way out of a lost visit. */
export const newLinkNote = (shareId: string | null): string | null =>
  shareId !== null && rightsOf(shareId) === null ? null : "Ask the owner for a new link.";

export const composerNote = (rights: ForkShareRights | undefined): string | null =>
  rights === "direct" ? "Your message goes straight to the agent" : null;

/** Empty for a link without an end. T3 Code's own ones last a day at most. */
export function linkTimeLeft(expiresAt: string, now: number): string | null {
  if (expiresAt === SHARE_WITHOUT_END) return "";
  return Date.parse(expiresAt) - now > DAY_MS ? shareTimeLeft(expiresAt, now) : null;
}
