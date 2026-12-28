/** How the messages of guests wait on a thread. See `isMailbox` in the shared package. */
import type { GuestMessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkGuest } from "@t3tools/contracts/fork/shares";
import type { ThreadGuestMessage, ThreadGuestShare } from "@t3tools/contracts/guestShare";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { isMailbox, mailboxId, SHARE_WITHOUT_END } from "@t3tools/shared/fork/shares";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "../orchestration-v2/ProjectionStore.ts";
import { continuedRunId } from "./ownContinuation.ts";

type Threads = Orchestrator.OrchestratorV2["Service"];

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

/** All guests share the mailbox, but the limits are for each guest and each link. */
export const ofSameGuest =
  (guest: ForkGuest | undefined) =>
  (message: ThreadGuestMessage): boolean =>
    message.guest?.guestId === guest?.guestId;
export const ofSameLink =
  (guest: ForkGuest | undefined) =>
  (message: ThreadGuestMessage): boolean =>
    message.guest?.linkId === guest?.linkId;

/** Whether the server gave the message to the agent, so that the owner has not read it. */
export const isUnread = (
  message: Pick<OrchestrationV2ConversationMessage, "context" | "creationSource"> | undefined,
): boolean => message?.context?.guest !== undefined && message.creationSource === "server";

/** Whether the agent works in this run on what a guest sent it without the owner. */
export const isForGuest = Effect.fn("guestMailbox.isForGuest")(function* <E>(
  read: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, E>,
  run: OrchestrationV2Run,
) {
  const { threadId } = run;
  let asked: OrchestrationV2Run | undefined = run;
  let userMessageId = run.userMessageId;
  while (asked !== undefined) {
    userMessageId = asked.userMessageId;
    const before: RunId | undefined = continuedRunId(asked);
    if (before === undefined) break;
    asked = (yield* read(threadId, ["runs"], { runIds: [before] })).runs[0];
  }
  const { messages } = yield* read(threadId, ["messages"], { messageIds: [userMessageId] });
  return isUnread(messages[0]);
});

/** What a guest wrote, while it waits for the owner or, in the queue, for the agent. */
export type WaitingMessage = { readonly guest: ForkGuest } & (
  | { readonly messageId: GuestMessageId }
  | { readonly runId: RunId }
);

export const waitingMessages = Effect.fn("guestMailbox.waitingMessages")(function* (
  threads: Pick<Threads, "getThreadRecords">,
  threadId: ThreadId,
) {
  const { thread, runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
    runStatuses: ["queued"],
  });
  const forOwner = (thread.guestShare?.messages ?? []).flatMap(
    ({ id: messageId, status, guest }): ReadonlyArray<WaitingMessage> =>
      status === "pending" && guest !== undefined ? [{ guest, messageId }] : [],
  );
  if (runs.length === 0) return forOwner;
  const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
    messageIds: runs.map(({ userMessageId }) => userMessageId),
  });
  const forAgent = runs.flatMap(({ id: runId, userMessageId }): ReadonlyArray<WaitingMessage> => {
    const message = messages.find(({ id }) => id === userMessageId);
    const guest = message?.context?.guest?.from;
    return guest !== undefined && isUnread(message) ? [{ guest, runId }] : [];
  });
  return [...forOwner, ...forAgent];
});
