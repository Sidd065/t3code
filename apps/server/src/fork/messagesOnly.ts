/**
 * What a guest gets of a thread when the link shows only its messages. It names what may pass, so
 * whatever else T3 Code stores, now or later, stays hidden.
 */
import { CheckpointId, CheckpointScopeId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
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
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Struct from "effect/Struct";

type Context = OrchestrationMessageContext | undefined;

/** The page writes "Agent" where it names the model otherwise. */
const NO_ACCOUNT = ProviderInstanceId.make("agent");
const NO_MODEL: ModelSelection = { instanceId: NO_ACCOUNT, model: "Agent" };

export const threadRecord = (thread: OrchestrationV2AppThread): OrchestrationV2AppThread => ({
  ...Struct.pick(thread, [
    "createdBy",
    "creationSource",
    "id",
    "title",
    "runtimeMode",
    "interactionMode",
    "forkedFrom",
    "createdAt",
    "updatedAt",
    "archivedAt",
    "guestShare",
    "deletedAt",
  ]),
  projectId: ProjectId.make("shared"),
  providerInstanceId: NO_ACCOUNT,
  modelSelection: NO_MODEL,
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: thread.id },
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
});

const runRecord = (run: OrchestrationV2Run): OrchestrationV2Run => ({
  ...Struct.pick(run, [
    "id",
    "threadId",
    "ordinal",
    "userMessageId",
    "rootNodeId",
    "activeAttemptId",
    "status",
    "queuePosition",
    "queueHeld",
    "requestedAt",
    "startedAt",
    "completedAt",
    "workStartedAt",
  ]),
  providerInstanceId: NO_ACCOUNT,
  modelSelection: NO_MODEL,
  providerThreadId: null,
  checkpointId: null,
  contextHandoffId: null,
});

/** Files of the owner stay with the owner. Pictures belong to what was said, as a guest's files do. */
const mayPass = (context: Context) => (attachment: ChatAttachment) =>
  context?.guest !== undefined || attachment.type === "image";

/** The text, and the names of the files that do not pass. */
function textWithFiles(
  text: string,
  attachments: ReadonlyArray<ChatAttachment>,
  context: Context,
): string {
  const passes = mayPass(context);
  const names = attachments.filter((file) => !passes(file)).map(({ name }) => name);
  return names.length === 0 ? text : `${text}\n\n(Attached: ${names.join(", ")})`.trimStart();
}

const guestOf = (context: Context) =>
  context?.guest === undefined
    ? {}
    : { context: { version: context.version, guest: context.guest, records: [] } };

/** Null: nobody said it, such as a report of finished work. */
function messageRecord(
  message: OrchestrationV2ConversationMessage,
): OrchestrationV2ConversationMessage | null {
  const { role, notification, delegatedCompletion, attachments, context } = message;
  if (role === "system" || notification !== undefined || delegatedCompletion !== undefined) {
    return null;
  }
  return {
    ...Struct.pick(message, [
      "createdBy",
      "creationSource",
      "idleCompaction",
      "workflowScript",
      "id",
      "threadId",
      "runId",
      "nodeId",
      "role",
      "mediaSizes",
      "streaming",
      "createdAt",
      "updatedAt",
    ]),
    text: textWithFiles(message.text, attachments, context),
    attachments: attachments.filter(mayPass(context)),
    ...guestOf(context),
  };
}

const rowOf = (item: OrchestrationV2TurnItem) => ({
  ...Struct.pick(item, [
    "id",
    "threadId",
    "runId",
    "nodeId",
    "parentItemId",
    "ordinal",
    "status",
    "startedAt",
    "completedAt",
    "updatedAt",
  ]),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  title: null,
});

const NO_CHECKPOINT = CheckpointId.make("none");
const NO_SCOPE = CheckpointScopeId.make("none");
const AT_WORK: ReadonlyArray<OrchestrationV2TurnItem["status"]> = ["pending", "running", "waiting"];

/** What was said passes. The rest keeps its place, which pages of older turns count, as a blank. */
export function turnItem(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  const row = rowOf(item);
  switch (item.type) {
    case "user_message":
      return {
        ...row,
        ...Struct.pick(item, [
          "type",
          "createdBy",
          "creationSource",
          "messageId",
          "idleCompaction",
          "workflowScript",
          "freshContext",
          "inputIntent",
        ]),
        text: textWithFiles(item.text, item.attachments, item.context),
        attachments: item.attachments.filter(mayPass(item.context)),
        ...guestOf(item.context),
      };
    case "assistant_message": {
      const said = Struct.pick(item, [
        "type",
        "phase",
        "delivery",
        "messageId",
        "mediaSizes",
        "streaming",
      ]);
      const files = item.attachments ?? [];
      return {
        ...row,
        ...said,
        text: textWithFiles(item.text, files, undefined),
        ...(files.length === 0 ? {} : { attachments: files.filter(mayPass(undefined)) }),
      };
    }
    case "proposed_plan":
      return { ...row, ...Struct.pick(item, ["type", "planId", "markdown", "streaming"]) };
    case "user_input_request":
      return {
        ...row,
        ...Struct.pick(item, ["type", "requestId", "questions", "questionAnswer", "responseMode"]),
      };
    default:
      // The page says "Thinking" for the first, and nothing for the second.
      return AT_WORK.includes(item.status)
        ? { ...row, type: "reasoning", text: "", streaming: false }
        : {
            ...row,
            type: "checkpoint",
            checkpointId: NO_CHECKPOINT,
            scopeId: NO_SCOPE,
            files: [],
          };
  }
}

export const isBlank = (item: OrchestrationV2TurnItem): boolean =>
  (item.type === "reasoning" && item.text === "") ||
  (item.type === "checkpoint" && item.checkpointId === NO_CHECKPOINT);

export const visibleRow = (
  row: OrchestrationV2ProjectedTurnItem,
): OrchestrationV2ProjectedTurnItem => ({
  ...Struct.pick(row, ["position", "visibility", "sourceThreadId", "sourceItemId"]),
  item: turnItem(row.item),
});

const messageRecords = (
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): ReadonlyArray<OrchestrationV2ConversationMessage> =>
  messages.map(messageRecord).filter((message) => message !== null);

/** The service asks for no other lists. One that it misses here fails the request. */
export function records<R extends Pick<OrchestrationV2ThreadProjection, "thread">>(all: R): R {
  const { thread, messages }: Partial<OrchestrationV2ThreadProjection> = all;
  return {
    thread: thread === undefined ? undefined : threadRecord(thread),
    ...(messages === undefined ? {} : { messages: messageRecords(messages) }),
  } as R;
}

export const projection = (
  full: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection => ({
  thread: threadRecord(full.thread),
  runs: full.runs.map(runRecord),
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: messageRecords(full.messages),
  plans: [],
  turnItems: full.turnItems.map(turnItem),
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: full.visibleTurnItems.map(visibleRow),
  updatedAt: full.updatedAt,
});

export const historyPage = (
  page: OrchestrationV2ThreadHistoryPage,
): OrchestrationV2ThreadHistoryPage => ({
  ...Struct.pick(page, [
    "snapshotSequence",
    "nextCursor",
    "hasMoreHistory",
    "deferredTurn",
    "detached",
    "hasEarlierUserMessage",
  ]),
  items: page.items.map(visibleRow),
  ...(page.messages === undefined ? {} : { messages: messageRecords(page.messages) }),
});

/** Null: the guest does not get it. The events of the thread itself are for the caller. */
export function eventRecord(event: OrchestrationV2DomainEvent): OrchestrationV2DomainEvent | null {
  const base = Struct.pick(event, ["id", "threadId", "runId", "nodeId", "occurredAt"]);
  switch (event.type) {
    case "run.created":
    case "run.updated":
      return { ...base, type: event.type, payload: runRecord(event.payload) };
    case "turn-item.updated":
      return { ...base, type: event.type, payload: turnItem(event.payload) };
    case "message.updated": {
      const payload = messageRecord(event.payload);
      return payload === null ? null : { ...base, type: event.type, payload };
    }
    default:
      return null;
  }
}
