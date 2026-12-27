/**
 * What an agent gets when nobody answered its question in time. Clients know an answer by this
 * text, and offer to answer after all.
 */
export const AUTO_ANSWER =
  "Nobody answered in time. This reply is automatic, as the user set it up: go on with what you recommend, and write down which assumption you made. Leave out steps that cannot be undone. An answer may still come later.";

/** What the agent gets when the owner answers a question that it went on without. */
export const lateAnswerText = (
  questions: ReadonlyArray<{ readonly question: string }>,
  answer: string,
) =>
  `My answer to your question “${questions.map(({ question }) => question).join(" ")}”: ${answer}`;

/** What an agent gets when the owner approves its plan with one tap. */
export const PLAN_APPROVAL = "The plan is approved. Implement it.";

/** The same when nobody looked at the plan in time. */
export const AUTO_PLAN_APPROVAL =
  "Nobody looked at the plan in time. This reply is automatic, as the user set it up: the plan counts as approved. Implement it now, and leave out steps that cannot be undone.";
