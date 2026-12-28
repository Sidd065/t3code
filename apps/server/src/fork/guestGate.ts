/**
 * Keeps what guests wrote from an account that is only for its owner. A thread can change its
 * account while a message waits in the queue, so this asks at the moment the agent would get it.
 */
import type { ThreadGuestMessage } from "@t3tools/contracts/guestShare";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { isOpenToGuests } from "@t3tools/shared/fork/shares";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { isUnread, mailboxFor } from "./guestMailbox.ts";

type Records = Pick<OrchestrationV2ThreadProjection, "thread" | "messages">;

const messageOf = ({ messages }: Records, run: OrchestrationV2Run) =>
  messages.find(({ id }) => id === run.userMessageId);

export const make = (accounts: ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]) => {
  /** Whether guests may reach the agent without the owner. An account that is gone says no. */
  const isOpen = ({ instanceId, model }: ModelSelection) =>
    accounts.get(instanceId).pipe(
      Effect.map(({ driver }) => isOpenToGuests(driver, model)),
      Effect.orElseSucceed(() => false),
    );
  return {
    isOpen,
    /** Whether the queued message has to go back to the owner instead of starting. */
    keepsBack: (records: Records, run: OrchestrationV2Run, selection: ModelSelection) =>
      isUnread(messageOf(records, run))
        ? Effect.map(isOpen(selection), (open) => !open)
        : Effect.succeed(false),
  } as const;
};

/** Puts what a guest wrote back into the mailbox, where it waits for the owner like any other. */
export function backToOwner(
  records: Records,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const { thread } = records;
  const message = messageOf(records, run);
  const { guestMessageId: id, text, from: guest } = message?.context?.guest ?? {};
  const share = mailboxFor(thread.guestShare ?? null, { threadId: thread.id, guest }, now);
  if (message === undefined || id === undefined || guest === undefined || share === null) return [];
  const { createdAt, attachments } = message;
  const waiting: ThreadGuestMessage = {
    id,
    text: text ?? "",
    status: "pending",
    submittedAt: DateTime.formatIso(createdAt),
    ...(attachments.length === 0 ? {} : { attachments }),
    guest,
  };
  const isKnown = share.messages.some((other) => other.id === id);
  const messages = isKnown
    ? share.messages.map((other) => (other.id === id ? waiting : other))
    : [...share.messages, waiting];
  return [
    {
      type: "thread.guest-share-updated",
      threadId: thread.id,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: { ...thread, guestShare: { ...share, messages }, updatedAt: now },
    },
  ];
}
