/**
 * T3 Code drops what waits in a thread that goes to the archive. A deleted thread only rests there,
 * so what was written for its agent stays and is there again with the thread.
 */
import { CommandId, type MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { isMailbox } from "@t3tools/shared/fork/shares";
import * as Effect from "effect/Effect";

const FROM_TRASH = "command:fork-trash:";

/** A refused command id stays refused, so every try has its own. */
export const trashCommandId = (type: string, threadId: ThreadId, now: number) =>
  CommandId.make(`${FROM_TRASH}${type}:${threadId}:${now}`);

/** The messages of guests that wait for the owner. A link of T3 Code's own ends with any archive. */
export const restingMailbox = (
  commandId: CommandId,
  share: ThreadGuestShare | null | undefined,
): ThreadGuestShare | null =>
  share && isMailbox(share) && commandId.startsWith(FROM_TRASH) ? share : null;

/** The runs that stay in the queue. What only wakes an agent is out of date once it is back. */
export const restingQueue = Effect.fnUntraced(function* <E, R>(
  commandId: CommandId,
  runs: ReadonlyArray<OrchestrationV2Run>,
  load: (messageIds: ReadonlyArray<MessageId>) => Effect.Effect<
    {
      readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
    },
    E,
    R
  >,
) {
  const queued = runs.filter(({ status }) => status === "queued");
  if (queued.length === 0 || !commandId.startsWith(FROM_TRASH)) return [];
  const { messages } = yield* load(queued.map(({ userMessageId }) => userMessageId));
  const written = new Set(
    messages.flatMap(({ id, notification, delegatedCompletion }) =>
      notification === undefined && delegatedCompletion === undefined ? [id] : [],
    ),
  );
  return queued.filter(({ userMessageId }) => written.has(userMessageId));
});
