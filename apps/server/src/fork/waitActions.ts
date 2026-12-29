/** What a thread does when it goes on by itself. Each is a command that a person has in the app too. */
import {
  CommandId,
  type GuestMessageId,
  MessageId,
  type ProviderSessionId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ThreadGuestMessage } from "@t3tools/contracts/guestShare";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2PlanArtifact,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { AUTO_PLAN_APPROVAL, PLAN_APPROVAL } from "@t3tools/shared/fork/autoAnswer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  cancelledRosterTaskWork,
  restartCancelledBackgroundWorkNote,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { autoAnswers } from "./autoAnswer.ts";

type Threads = ThreadManagement.ThreadManagementService["Service"];

export type WaitActionError =
  | ProjectionStore.ProjectionStoreV2Error
  | Effect.Error<ReturnType<Threads["dispatch"] | Threads["recoverDelegatedTask"]>>;

/** The session that ends when a thread leaves its account, and what is open in it. */
export interface EndingSession {
  readonly id: ProviderSessionId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
}

/** What the agent has to know about the work that its new session does not have. */
const endedWork = ({ tasks }: EndingSession) =>
  tasks.length === 0
    ? "Note: this thread moved to another account. Work that still ran in the background has ended and does not report back. Start again what you still need."
    : restartCancelledBackgroundWorkNote(tasks.map(cancelledRosterTaskWork), "account_change");

const BY_SERVER = { createdBy: "agent", creationSource: "server" } as const;

export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;

  /** A refused command id stays refused, so every try has its own. */
  const tryId = (what: string) =>
    Effect.map(DateTime.now, (now) => `fork-${what}:${DateTime.toEpochMillis(now)}`);
  const commandId = (what: string) =>
    Effect.map(tryId(what), (id) => CommandId.make(`command:${id}`));

  const endSession = Effect.fnUntraced(function* (threadId: ThreadId, session: EndingSession) {
    yield* threads.dispatch({
      type: "provider-session.detach",
      commandId: yield* commandId(`end-session:${session.id}`),
      threadId,
      providerSessionId: session.id,
      reason: "The thread continues with another account.",
    });
  });

  /** Tells the agent to decide by itself. */
  const answer = Effect.fn("waitActions.answer")(function* (
    threadId: ThreadId,
    request: OrchestrationV2RuntimeRequest,
  ) {
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["user_input_request"],
      turnItemRequestIds: [request.id],
    });
    const questions = turnItems.flatMap((item) =>
      item.type === "user_input_request" ? item.questions : [],
    );
    yield* threads.dispatch({
      type: "runtime-request.respond",
      commandId: yield* commandId(`answer:${request.id}`),
      threadId,
      requestId: request.id,
      answers: autoAnswers(questions),
      ...BY_SERVER,
    });
  });

  const decide = Effect.fn("waitActions.decide")(function* (
    threadId: ThreadId,
    request: OrchestrationV2RuntimeRequest,
    decision: "accept" | "decline",
  ) {
    const { responseCapability: way } = request;
    const explains = decision === "decline" && way.type === "live" && way.supportsFeedback === true;
    yield* threads.dispatch({
      type: "runtime-request.respond",
      commandId: yield* commandId(`${decision}:${request.id}`),
      threadId,
      requestId: request.id,
      decision,
      ...(explains
        ? { feedback: "Nobody answered in time, so this is not allowed now. Go on without it." }
        : {}),
      ...BY_SERVER,
    });
  });

  /** Lets the agent go on where `run` stopped, and first ends a session that is in the way. */
  const goOn = Effect.fn("waitActions.goOn")(function* (input: {
    readonly run: OrchestrationV2Run;
    readonly selection: ModelSelection;
    readonly ends: EndingSession | null;
    readonly summary: string;
  }) {
    const { run, ends } = input;
    if (ends !== null) yield* endSession(run.threadId, ends);
    const id = yield* tryId(`go-on:${run.id}`);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:${id}`),
      messageId: MessageId.make(`message:${id}`),
      threadId: run.threadId,
      manualContinuationOfRunId: run.id,
      modelSelection: input.selection,
      text: "",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary: input.summary,
        ...(ends === null ? {} : { detail: endedWork(ends) }),
      },
      ...BY_SERVER,
    });
  });

  /** Ends a session that is in the way, and lets the agent start on `selection` what it still needs. */
  const endWork = Effect.fn("waitActions.endWork")(function* (input: {
    readonly threadId: ThreadId;
    readonly selection: ModelSelection;
    readonly ends: EndingSession;
    readonly summary: string;
  }) {
    const { threadId, ends } = input;
    yield* endSession(threadId, ends);
    const id = yield* tryId(`end-work:${ends.id}`);
    const note = endedWork(ends);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:${id}`),
      messageId: MessageId.make(`message:${id}`),
      threadId,
      modelSelection: input.selection,
      text: note,
      attachments: [],
      // T3 Code takes a notice only this way. An idle thread starts it at once.
      dispatchMode: { type: "queue_after_active" },
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary: input.summary,
        detail: note,
      },
      ...BY_SERVER,
    });
  });

  const select = Effect.fn("waitActions.select")(function* (
    threadId: ThreadId,
    selection: ModelSelection,
  ) {
    yield* threads.dispatch({
      type: "thread.model-selection.set",
      commandId: yield* commandId(`select:${threadId}`),
      threadId,
      modelSelection: selection,
    });
  });

  const implementPlan = Effect.fn("waitActions.implementPlan")(function* (
    thread: OrchestrationV2AppThread,
    plan: OrchestrationV2PlanArtifact,
    by: "owner" | "server",
  ) {
    if (thread.interactionMode === "plan") {
      yield* threads.dispatch({
        type: "thread.interaction-mode.set",
        commandId: yield* commandId(`leave-plan-mode:${plan.id}`),
        threadId: thread.id,
        interactionMode: "default",
      });
    }
    const id = yield* tryId(`implement:${plan.id}`);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:${id}`),
      messageId: MessageId.make(`message:${id}`),
      threadId: thread.id,
      text: by === "owner" ? PLAN_APPROVAL : AUTO_PLAN_APPROVAL,
      attachments: [],
      sourcePlanRef: { threadId: thread.id, planId: plan.id },
      dispatchMode: { type: "start_immediately" },
      ...(by === "owner" ? { createdBy: "user", creationSource: "server" } : BY_SERVER),
    });
  });

  /** Starts the messages that wait behind a stop which is over. */
  const resumeQueue = Effect.fn("waitActions.resumeQueue")(function* (threadId: ThreadId) {
    yield* threads.dispatch({
      type: "queue.resume",
      commandId: yield* commandId(`resume-queue:${threadId}`),
      threadId,
    });
  });

  /** Tells the parent of a delegated thread that the run is the end of the task. */
  const report = Effect.fn("waitActions.report")(function* (run: OrchestrationV2Run) {
    yield* threads.recoverDelegatedTask(run.threadId, { sourceRunId: run.id });
  });

  const moveQueued = Effect.fn("waitActions.moveQueued")(function* (
    run: OrchestrationV2Run,
    message: OrchestrationV2ConversationMessage,
    selection: ModelSelection,
  ) {
    yield* threads.dispatch({
      type: "queued-run.edit",
      commandId: yield* commandId(`move-queued:${run.id}`),
      threadId: run.threadId,
      runId: run.id,
      text: message.text,
      modelSelection: selection,
    });
  });

  /** Gives the agent what a guest wrote. It learns who the guest is, and who sends the message. */
  const sendGuestMessage = Effect.fn("waitActions.sendGuestMessage")(function* (
    threadId: ThreadId,
    { id: guestMessageId, attachments = [] }: Pick<ThreadGuestMessage, "id" | "attachments">,
    by: "owner" | "server",
  ) {
    const id = yield* tryId(`guest:${guestMessageId}`);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:${id}`),
      messageId: MessageId.make(`message:${id}`),
      threadId,
      guestMessageId,
      text: "",
      attachments,
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: by === "owner" ? "mobile" : "server",
    });
  });

  const dismissGuestMessage = Effect.fn("waitActions.dismissGuestMessage")(function* (
    threadId: ThreadId,
    guestMessageId: GuestMessageId,
  ) {
    yield* threads.dispatch({
      type: "thread.guest-message.dismiss",
      commandId: yield* commandId(`dismiss:${guestMessageId}`),
      threadId,
      guestMessageId,
    });
  });

  /** Takes a message out of the queue before the agent gets it. */
  const cancelQueued = Effect.fn("waitActions.cancelQueued")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    yield* threads.dispatch({
      type: "queued-run.cancel",
      commandId: yield* commandId(`cancel-queued:${runId}`),
      threadId,
      runId,
    });
  });

  return {
    sendGuestMessage,
    dismissGuestMessage,
    cancelQueued,
    answer,
    decide,
    goOn,
    endWork,
    select,
    implementPlan,
    resumeQueue,
    moveQueued,
    report,
  } as const;
});
