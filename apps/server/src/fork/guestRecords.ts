/**
 * What a guest gets of a thread. How much of the agent's work is in it depends on the link. The
 * rest is the same for all: nothing that the owner wrote but did not send, or took back, nothing
 * about other guests, and nothing of what the owner keeps beside the thread.
 */
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Struct from "effect/Struct";

type Message = OrchestrationV2ConversationMessage;
type Item = OrchestrationV2TurnItem;
type Row = OrchestrationV2ProjectedTurnItem;
type Projection = OrchestrationV2ThreadProjection;

/** What a kind of link lets through. */
export interface Shown {
  readonly thread: (thread: OrchestrationV2AppThread) => OrchestrationV2AppThread;
  readonly run: (run: OrchestrationV2Run) => OrchestrationV2Run;
  /** Null: nobody said it. */
  readonly message: (message: Message) => Message | null;
  readonly item: (item: Item) => Item;
  /** The records of the agent's work, beside the rows. */
  readonly work: boolean;
}

/** The words of the guest, without the link and the mailbox that they came through. */
function withoutOrigin<Said extends Pick<Message, "context">>(said: Said): Said {
  const { context } = said;
  if (context?.guest === undefined) return said;
  const guest = Struct.pick(context.guest, ["guestMessageId", "name", "text"]);
  return { ...said, context: { ...context, guest } };
}

export const everything: Shown = {
  thread: (thread) => ({
    ...Struct.pick(thread, [
      "createdBy",
      "creationSource",
      "id",
      "projectId",
      "title",
      "providerInstanceId",
      "modelSelection",
      "runtimeMode",
      "interactionMode",
      "pullRequests",
      "activeProviderThreadId",
      "lineage",
      "forkedFrom",
      "createdAt",
      "updatedAt",
      "archivedAt",
      "guestShare",
      "deletedAt",
    ]),
    branch: null,
    worktreePath: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
  }),
  run: (run) => run,
  message: withoutOrigin,
  item: (item) => (item.type === "user_message" ? withoutOrigin(item) : item),
  work: true,
};

const NO_WORK = {
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  plans: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
} satisfies Partial<Projection>;

export const make = (shown: Shown, guestId: string) => {
  const isOwn = ({ context }: Pick<Message, "context">) =>
    context?.guest?.from?.guestId === guestId;

  /** The owner wrote it, and the agent did not get it yet. */
  const isUnsent = (item: Item) =>
    item.type === "user_message" &&
    item.inputIntent === "queued_turn" &&
    item.status === "pending" &&
    !isOwn(item);
  const itemOf = (item: Item) => (isUnsent(item) ? null : shown.item(item));

  const rows = (all: ReadonlyArray<Row>) =>
    all.flatMap((full): ReadonlyArray<Row> => {
      const item = itemOf(full.item);
      const place = Struct.pick(full, ["position", "visibility", "sourceThreadId", "sourceItemId"]);
      return item === null ? [] : [{ ...place, item }];
    });

  /** The page writes what was said from its rows. The records add only what has none, or no end yet. */
  const messagesOf = (all: ReadonlyArray<Message>, beside: ReadonlyArray<Row>) => {
    const answers = new Set(
      beside.flatMap(({ item }) => (item.type === "assistant_message" ? [item.messageId] : [])),
    );
    return all
      .filter((message) => isOwn(message) || answers.has(message.id))
      .map(shown.message)
      .filter((message) => message !== null);
  };

  /** The caller has seen to the record of the thread already. */
  const projection = (full: Projection): Projection => ({
    ...(shown.work ? full : { ...NO_WORK, updatedAt: full.updatedAt }),
    thread: full.thread,
    runs: full.runs.map(shown.run),
    messages: messagesOf(full.messages, full.visibleTurnItems),
    turnItems: full.turnItems.map(itemOf).filter((item) => item !== null),
    visibleTurnItems: rows(full.visibleTurnItems),
  });

  const historyPage = (
    full: OrchestrationV2ThreadHistoryPage,
  ): OrchestrationV2ThreadHistoryPage => ({
    ...(shown.work
      ? full
      : Struct.pick(full, [
          "snapshotSequence",
          "nextCursor",
          "hasMoreHistory",
          "deferredTurn",
          "detached",
          "hasEarlierUserMessage",
        ])),
    items: rows(full.items),
    ...(full.messages === undefined ? {} : { messages: messagesOf(full.messages, full.items) }),
  });

  /** The event without what it says about the account. */
  const outline = <Event extends OrchestrationV2DomainEvent>(event: Event): Event =>
    shown.work
      ? event
      : (Struct.pick(event as OrchestrationV2DomainEvent, [
          "id",
          "type",
          "threadId",
          "runId",
          "nodeId",
          "occurredAt",
          "payload",
        ]) as Event);

  /** Null: the guest does not get it. Events with the record of the thread are for the caller. */
  const event = (full: OrchestrationV2DomainEvent): OrchestrationV2DomainEvent | null => {
    switch (full.type) {
      case "run.created":
      case "run.updated":
        return { ...outline(full), payload: shown.run(full.payload) };
      case "turn-item.updated": {
        const payload = itemOf(full.payload);
        return payload === null ? null : { ...outline(full), payload };
      }
      case "message.updated": {
        if (full.payload.role !== "assistant" && !isOwn(full.payload)) return null;
        const payload = shown.message(full.payload);
        return payload === null ? null : { ...outline(full), payload };
      }
      // It has the words that the owner searched for when they opened the thread.
      case "thread.visit-recorded":
        return null;
      default:
        return shown.work ? full : null;
    }
  };

  return {
    thread: shown.thread,
    item: itemOf,
    rows,
    projection,
    historyPage,
    outline,
    event,
  };
};
