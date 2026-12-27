import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import { AUTO_ANSWER } from "@t3tools/shared/fork/autoAnswer";

/** The answers for an agent whose question nobody answered: it decides by itself and says how. */
export function autoAnswers(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
): Record<string, string> {
  return Object.fromEntries(
    questions.map((question) => {
      if (question.allowCustomAnswer !== false) return [question.id, AUTO_ANSWER];
      // Only a listed option counts here. Agents put the one they recommend first, or say so.
      const option =
        question.options.find(({ label }) => /\brecommended\b/i.test(label)) ?? question.options[0];
      return [question.id, option?.value ?? option?.label ?? AUTO_ANSWER];
    }),
  );
}
