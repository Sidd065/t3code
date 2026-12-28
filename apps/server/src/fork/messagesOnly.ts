/**
 * What a guest gets when the link shows only the messages. It names what may pass, so whatever
 * else T3 Code stores, now or later, stays hidden.
 */
import { CheckpointId, CheckpointScopeId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Struct from "effect/Struct";

import type { Shown } from "./guestRecords.ts";

type Context = OrchestrationMessageContext | undefined;

/** The page writes "Agent" where it names the model otherwise. */
export const NO_ACCOUNT = ProviderInstanceId.make("agent");
const NO_MODEL: ModelSelection = { instanceId: NO_ACCOUNT, model: "Agent" };

const threadRecord = (thread: OrchestrationV2AppThread): OrchestrationV2AppThread => ({
  ...Struct.pick(thread, [
    "createdBy",
    "creationSource",
    "id",
    "title",
    "createdAt",
    "updatedAt",
    "archivedAt",
    "guestShare",
    "deletedAt",
  ]),
  projectId: ProjectId.make("shared"),
  providerInstanceId: NO_ACCOUNT,
  modelSelection: NO_MODEL,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  forkedFrom: null,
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

const guestOf = (context: Context) => {
  if (context?.guest === undefined) return {};
  const guest = Struct.pick(context.guest, ["guestMessageId", "name", "text"]);
  return { context: { version: context.version, guest, records: [] } };
};

/** Some providers note their own news as messages of the user. */
const isNote = ({
  createdBy,
  creationSource,
}: Pick<OrchestrationV2ConversationMessage, "createdBy" | "creationSource">) =>
  createdBy === "agent" && creationSource === "provider";

/** Null: nobody said it, such as a report of finished work. */
function messageRecord(
  message: OrchestrationV2ConversationMessage,
): OrchestrationV2ConversationMessage | null {
  const { role, notification, delegatedCompletion, attachments, context } = message;
  if (role === "system" || notification !== undefined || delegatedCompletion !== undefined) {
    return null;
  }
  if (role === "user" && isNote(message)) return null;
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

const AT_WORK: ReadonlyArray<OrchestrationV2TurnItem["status"]> = ["pending", "running", "waiting"];
const NO_CHECKPOINT = CheckpointId.make("none");
const NO_SCOPE = CheckpointScopeId.make("none");
const NO_TIME = DateTime.makeUnsafe(0);

const rowOf = (item: OrchestrationV2TurnItem) => ({
  ...Struct.pick(item, ["id", "threadId", "runId", "nodeId", "parentItemId", "ordinal"]),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  title: null,
});

/** The rest keeps its place, which pages of older turns count. */
const blank = (item: OrchestrationV2TurnItem): OrchestrationV2TurnItem =>
  // The page says "Thinking" for the first, and nothing for the second.
  AT_WORK.includes(item.status)
    ? {
        ...rowOf(item),
        ...Struct.pick(item, ["startedAt", "updatedAt"]),
        type: "reasoning",
        text: "",
        streaming: false,
        status: "running",
        completedAt: null,
      }
    : {
        ...rowOf(item),
        type: "checkpoint",
        checkpointId: NO_CHECKPOINT,
        scopeId: NO_SCOPE,
        files: [],
        status: "completed",
        startedAt: null,
        completedAt: null,
        updatedAt: NO_TIME,
      };

export const isBlank = (item: OrchestrationV2TurnItem): boolean =>
  (item.type === "reasoning" && item.text === "") ||
  (item.type === "checkpoint" && item.checkpointId === NO_CHECKPOINT);

function turnItem(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  const row = {
    ...rowOf(item),
    ...Struct.pick(item, ["status", "startedAt", "completedAt", "updatedAt"]),
  };
  switch (item.type) {
    case "user_message":
      if (isNote(item)) return blank(item);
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
    case "user_input_request": {
      const answer = item.questionAnswer;
      const files = Object.entries(answer?.attachmentsByQuestionId ?? {});
      return {
        ...row,
        ...Struct.pick(item, ["type", "requestId", "questions", "responseMode"]),
        ...(answer === undefined
          ? {}
          : {
              questionAnswer: {
                ...Struct.pick(answer, ["requestId", "questionTextById", "answers"]),
                attachmentsByQuestionId: Object.fromEntries(
                  files.map(([id, attached]) => [id, attached.filter(mayPass(undefined))]),
                ),
              },
            }),
      };
    }
    default:
      return blank(item);
  }
}

export const messagesOnly: Shown = {
  thread: threadRecord,
  run: runRecord,
  message: messageRecord,
  item: turnItem,
  work: false,
};
