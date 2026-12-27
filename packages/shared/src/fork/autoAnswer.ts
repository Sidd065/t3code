/**
 * What an agent gets when nobody answered its question in time. Clients know an answer by this
 * text, and offer to answer after all.
 */
export const AUTO_ANSWER =
  "Nobody answered in time. This reply is automatic, as the user set it up: go on with what you recommend, and write down which assumption you made. Leave out steps that cannot be undone. An answer may still come later.";

/** What an agent gets when nobody looked at its plan in time. */
export const AUTO_PLAN_APPROVAL =
  "Nobody looked at the plan in time. This reply is automatic, as the user set it up: the plan counts as approved. Implement it now, and leave out steps that cannot be undone.";
