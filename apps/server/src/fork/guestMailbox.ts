/** How the messages of guests wait on a thread. See `isMailbox` in the shared package. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkGuest } from "@t3tools/contracts/fork/shares";
import type { ThreadGuestMessage, ThreadGuestShare } from "@t3tools/contracts/guestShare";
import type { OrchestrationV2CreationSource } from "@t3tools/contracts/orchestrationV2";
import { isMailbox, mailboxId, SHARE_WITHOUT_END } from "@t3tools/shared/fork/shares";
import * as DateTime from "effect/DateTime";

/** The mailbox of a thread, which is there as soon as the first guest writes. */
export function mailboxFor(
  share: ThreadGuestShare | null,
  submit: { readonly threadId: ThreadId; readonly guest?: ForkGuest | undefined },
  now: DateTime.Utc,
): ThreadGuestShare | null {
  if (submit.guest === undefined || (share !== null && isMailbox(share))) return share;
  return {
    id: mailboxId(submit.threadId),
    // No link leads to a mailbox, so this is no address.
    host: "guests",
    createdAt: DateTime.formatIso(now),
    expiresAt: SHARE_WITHOUT_END,
    guestName: "Guest",
    messages: [],
  };
}

/** Each guest has limits of its own, though all of them share the mailbox. */
export const ofSameGuest =
  (guest: ForkGuest | undefined) =>
  (message: ThreadGuestMessage): boolean =>
    message.guest?.guestId === guest?.guestId;

/** What the agent reads before the guest's words. The owner has not seen what the server sends. */
export const guestIntroduction = (
  name: string,
  sentFrom: OrchestrationV2CreationSource | undefined,
): string =>
  sentFrom === "server"
    ? `Message from guest ${name}, through a link that the owner shared:`
    : `Message from guest ${name}, sent by the owner:`;
