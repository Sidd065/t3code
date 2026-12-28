/** How much guests may leave behind, however often they open their link anew. */
import { GUEST_PENDING_MESSAGE_LIMIT } from "@t3tools/contracts/guestShare";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { GuestShareAccessError } from "../guest/GuestShareService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type { Visit } from "./ForkShares.ts";
import { waitingMessages } from "./guestMailbox.ts";

const WAITING_PER_LINK = 12;
const FILE_BYTES_PER_THREAD = 200 * 1024 * 1024;

/** A refusal in words of its own, which the guest reads as they are. */
export class GuestRefusal extends GuestShareAccessError.extend<GuestRefusal>("GuestRefusal")({
  words: Schema.String,
}) {
  override get message(): string {
    return this.words;
  }
}
const refusal = (words: string) => new GuestRefusal({ reason: "busy", words });
const unread = (cause: unknown) => new GuestShareAccessError({ reason: "rejected", cause });

export const make = Effect.gen(function* () {
  const threads = yield* Orchestrator.OrchestratorV2;
  /** The guests whose message is on its way. */
  const sending = new Set<string>();

  /** Asks before the server reads what a guest sends, and lets one message in until the scope closes. */
  const enter = Effect.fn("guestLimits.enter")(function* ({ link, guest }: Visit) {
    yield* Effect.acquireRelease(
      Effect.suspend(() => {
        if (sending.has(guest.id)) {
          return Effect.fail(refusal("Your last message is still on its way."));
        }
        sending.add(guest.id);
        return Effect.void;
      }),
      () => Effect.sync(() => sending.delete(guest.id)),
    );
    const waiting = yield* waitingMessages(threads, link.threadId).pipe(Effect.mapError(unread));
    const own = waiting.filter((message) => message.guest.guestId === guest.id);
    if (own.length >= GUEST_PENDING_MESSAGE_LIMIT) {
      return yield* own.some((message) => "messageId" in message)
        ? new GuestShareAccessError({ reason: "busy" })
        : refusal("Wait until the agent has read your earlier messages.");
    }
    if (waiting.filter((message) => message.guest.linkId === link.id).length >= WAITING_PER_LINK) {
      return yield* refusal("Too many messages wait already. Try again later.");
    }
  });

  /** Files that the agent got stay with the thread, so no answer makes room for new ones. */
  const roomForFiles = Effect.fn("guestLimits.roomForFiles")(function* ({ link }: Visit) {
    const { messages } = yield* threads
      .getThreadRecords(link.threadId, ["messages"], { messageRoles: ["user"] })
      .pipe(Effect.mapError(unread));
    const bytes = messages
      .flatMap(({ context, attachments }) => (context?.guest === undefined ? [] : attachments))
      .reduce((total, { sizeBytes }) => total + sizeBytes, 0);
    if (bytes >= FILE_BYTES_PER_THREAD) {
      return yield* refusal("This thread has no room for more files from guests.");
    }
  });

  return { enter, roomForFiles } as const;
});
