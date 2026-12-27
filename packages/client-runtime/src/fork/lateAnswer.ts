/** A question that the agent answered by itself, as long as the owner can still say something. */
import type { MessageId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import { AUTO_ANSWER } from "@t3tools/shared/fork/autoAnswer";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell, ThreadStructure } from "../state/models.ts";

export interface LateAnswer {
  readonly requestId: RuntimeRequestId;
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
}

/** The newest such question, or null once the owner wrote anything after it. */
export function lateAnswer(projection: ThreadStructure | null): LateAnswer | null {
  if (projection === null) return null;
  const request = projection.runtimeRequests.findLast(
    ({ kind, answers }) =>
      kind === "user_input" &&
      answers !== undefined &&
      Object.values(answers).some((answer) => answer === AUTO_ANSWER),
  );
  const answeredAt = request?.resolvedAt ?? null;
  if (request === undefined || answeredAt === null) return null;
  const isOver = projection.messages.some(
    ({ role, createdBy, createdAt }) =>
      role === "user" && createdBy === "user" && DateTime.isGreaterThan(createdAt, answeredAt),
  );
  if (isOver) return null;
  const item = projection.turnItems.findLast(
    (entry) => entry.type === "user_input_request" && entry.requestId === request.id,
  );
  return item?.type === "user_input_request"
    ? { requestId: request.id, questions: item.questions }
    : null;
}

/** The options that one tap can send, for a single question with one choice. */
export function lateAnswerOptions({ questions }: LateAnswer): ReadonlyArray<string> {
  const [question, ...others] = questions;
  return question === undefined || others.length > 0 || question.multiSelect === true
    ? []
    : question.options.map(({ label }) => label);
}

/** The message that tells the agent which option the owner would have taken. */
export const lateAnswerTurn = (
  thread: Pick<EnvironmentThreadShell, "id" | "runtimeMode" | "interactionMode">,
  { questions }: LateAnswer,
  answer: string,
  messageId: MessageId,
) => ({
  threadId: thread.id,
  message: {
    messageId,
    role: "user" as const,
    text: `My answer to your question “${questions.map(({ question }) => question).join(" ")}”: ${answer}`,
    attachments: [],
  },
  runtimeMode: thread.runtimeMode,
  interactionMode: thread.interactionMode,
});
