/**
 * Puts a conversation that an agent had outside of T3 Code into a thread of its own, and later adds
 * what is new in it. The events are those of T3 Code's `AgentSessionImporter`.
 */
import type { AgentSessionImportSource } from "@t3tools/contracts/agentSessions";
import {
  EventId,
  MessageId,
  type ProjectId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
} from "@t3tools/contracts/providerPolicy";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import {
  importedMessageEvents,
  type ImportedHistoryMessage,
} from "../orchestration-v2/importedHistory.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";

const PREFIX = "fork-history:v1";
/** Every other thread waits while a write is on its way, so a long conversation takes several. */
const MESSAGES_PER_WRITE = 100;

export interface Conversation {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly driver: ProviderDriverKind;
  /** The agent's own id, to go on with its own memory. Without one, it gets the text to read. */
  readonly nativeId: string | null;
  /** The entry of the agent's own file to go on at, when that is not its last one. */
  readonly resumeAt?: string | null;
  /** The file that the agent keeps, as it was when it was read. */
  readonly source: AgentSessionImportSource | null;
  readonly selection: ModelSelection;
  readonly folder: string;
  /** The folder again, when it is not the project's own one. */
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<ImportedHistoryMessage>;
  /** Stands above the messages. */
  readonly notice: string | null;
  /** What another app already knew about the thread. */
  readonly known?: Partial<
    Pick<
      OrchestrationV2AppThread,
      "titleRenamed" | "pinnedAt" | "settledOverride" | "settledAt" | "archivedAt"
    >
  >;
}

const utc = (value: string) => DateTime.makeUnsafe(value);

const titleOf = ({ title }: Conversation) => title.trim() || "Untitled thread";

const messagesFrom = (
  threadId: ThreadId,
  firstIndex: number,
  messages: ReadonlyArray<ImportedHistoryMessage>,
) =>
  Arr.chunksOf(messages, MESSAGES_PER_WRITE).map((piece, pieceIndex) =>
    piece.flatMap((message, index) =>
      importedMessageEvents({
        prefix: PREFIX,
        threadId,
        index: firstIndex + pieceIndex * MESSAGES_PER_WRITE + index,
        message,
      }),
    ),
  );

const lastMessageId = (threadId: ThreadId, count: number) =>
  MessageId.make(`${threadId}:${String(count - 1).padStart(6, "0")}`);

/** What the conversation has after the last message that its thread holds. */
function newMessages(
  { messages }: Conversation,
  last: { readonly role: string; readonly createdAt: DateTime.Utc } | undefined,
) {
  if (last === undefined) return messages;
  const lastAt = DateTime.toEpochMillis(last.createdAt);
  const place = messages.findLastIndex(
    ({ role, createdAt }) => role === last.role && Date.parse(createdAt) === lastAt,
  );
  return place === -1
    ? messages.filter(({ createdAt }) => Date.parse(createdAt) > lastAt)
    : messages.slice(place + 1);
}

function noticeEvent(threadId: ThreadId, at: DateTime.Utc, message: string) {
  const id = `${PREFIX}:notice:${threadId}`;
  return {
    id: EventId.make(id),
    type: "turn-item.updated",
    threadId,
    occurredAt: at,
    payload: {
      id: TurnItemId.make(id),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "system_notice",
      message,
    },
  } satisfies OrchestrationV2DomainEvent;
}

export const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;

  const create = Effect.fnUntraced(function* (conversation: Conversation) {
    const { threadId, driver, nativeId, resumeAt = null, selection } = conversation;
    const { instanceId } = selection;
    const createdAt = utc(conversation.createdAt);
    const updatedAt = utc(conversation.updatedAt);
    const providerThread: OrchestrationV2ProviderThread | null =
      nativeId === null
        ? null
        : {
            id: ids.derive.providerThread({
              driver,
              providerInstanceId: instanceId,
              nativeThreadId: nativeId,
            }),
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: { driver, nativeId, strength: "strong" },
            nativeConversationHeadRef:
              resumeAt === null ? null : { driver, nativeId: resumeAt, strength: "weak" },
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [],
            createdAt,
            updatedAt,
          };
    const thread: OrchestrationV2AppThread = {
      createdBy: "system",
      creationSource: "server",
      id: threadId,
      projectId: conversation.projectId,
      title: titleOf(conversation),
      providerInstanceId: instanceId,
      modelSelection: selection,
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      branch: conversation.branch,
      worktreePath: conversation.worktreePath,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: providerThread?.id ?? null,
      historyOrigin: "v1_import",
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt,
      updatedAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      unsettledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...conversation.known,
    };
    const [first = [], ...rest] = messagesFrom(threadId, 0, conversation.messages);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${PREFIX}:thread:${threadId}`),
          type: "thread.created",
          threadId,
          providerInstanceId: instanceId,
          occurredAt: createdAt,
          payload: thread,
        },
        ...(conversation.notice === null
          ? []
          : [noticeEvent(threadId, createdAt, conversation.notice)]),
        ...(providerThread === null
          ? []
          : [
              {
                id: EventId.make(`${PREFIX}:provider-thread:${threadId}`),
                type: "provider-thread.updated" as const,
                threadId,
                driver,
                providerInstanceId: instanceId,
                occurredAt: updatedAt,
                payload: providerThread,
              },
            ]),
        ...first,
      ],
    });
    return rest;
  });

  const add = Effect.fnUntraced(function* (
    conversation: Conversation,
    thread: OrchestrationV2AppThread,
  ) {
    const { threadId } = conversation;
    const count = yield* projections.getMessageCount(threadId);
    const { messages, providerThreads } = yield* projections.getThreadRecords(
      threadId,
      ["messages", "providerThreads"],
      { messageIds: [lastMessageId(threadId, count)] },
    );
    const fresh = newMessages(conversation, messages[0]);
    const title = thread.titleRenamed === true ? thread.title : titleOf(conversation);
    if (fresh.length === 0 && title === thread.title) return [];
    const [first = [], ...rest] = messagesFrom(threadId, count, fresh);
    const now = yield* DateTime.now;
    const wakes = thread.settledOverride === "settled" && fresh.some(({ role }) => role === "user");
    // A terminal goes on from the end, whatever place the owner had gone back to before.
    const wentBack = providerThreads.filter(
      ({ nativeConversationHeadRef }) => nativeConversationHeadRef !== null,
    );
    const atTheEnd = yield* Effect.forEach(wentBack, (providerThread) =>
      Effect.map(ids.allocate.event({ threadId }), (id) => ({
        id,
        type: "provider-thread.updated" as const,
        threadId,
        driver: providerThread.driver,
        providerInstanceId: providerThread.providerInstanceId,
        occurredAt: now,
        payload: { ...providerThread, nativeConversationHeadRef: null, updatedAt: now },
      })),
    );
    yield* eventSink.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId }),
          type: wakes ? "thread.unsettled" : "thread.metadata-updated",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: {
            ...thread,
            title,
            updatedAt: utc(conversation.updatedAt),
            ...(wakes ? { settledOverride: null, settledAt: null, unsettledAt: now } : {}),
          },
        },
        ...atTheEnd,
        ...first,
      ],
    });
    return rest;
  });

  const isUntouched = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
    if (thread.deletedAt !== null || thread.historyOrigin !== "v1_import") return false;
    const { runs } = yield* projections.getThreadRecords(thread.id, ["runs"], {
      latestRunLimit: 1,
    });
    return runs.length === 0;
  });

  /**
   * Whether `write` would do something. A deleted thread stays deleted, and from its first turn
   * here on a thread has a history of its own.
   */
  const accepts = Effect.fn("conversationWriter.accepts")(function* (threadId: ThreadId) {
    const thread = yield* projections.findThread(threadId);
    return thread === null || (yield* isUntouched(thread));
  });

  const write = Effect.fn("conversationWriter.write")(function* (conversation: Conversation) {
    const { threadId, driver, nativeId, source, selection } = conversation;
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const present = yield* projections.findThread(threadId);
        if (present !== null && !(yield* isUntouched(present))) return;
        const rest = yield* present === null ? create(conversation) : add(conversation, present);
        if (nativeId !== null) {
          yield* runtimes.upsert({
            threadId,
            providerName: driver,
            providerInstanceId: selection.instanceId,
            adapterKey: driver,
            runtimeMode: DEFAULT_RUNTIME_MODE,
            status: "stopped",
            lastSeenAt: conversation.updatedAt,
            resumeCursor:
              driver === "claudeAgent" ? { threadId, resume: nativeId } : { threadId: nativeId },
            runtimePayload: { cwd: conversation.folder },
          });
        }
        for (const events of rest) yield* eventSink.write({ events });
        // Last, so that a conversation whose writing was cut off is looked at again.
        if (source !== null) yield* runtimes.recordImportedTranscript({ threadId, source });
      }),
    );
  });

  return { accepts, write };
});
