/** Keeps a question of the agent open while the owner writes an answer to it. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkWait } from "@t3tools/contracts/fork/waits";

/** How often a machine hears that the owner is writing. Each time starts the question's wait again. */
const EVERY_MS = 20_000;

/** The answers that are being written, by `userInputDraftKey`. */
type AnswerDrafts = Readonly<Record<string, unknown>>;

/** Takes the drafts as they were and as they are, and tells the machine at the first key and then now and again. */
export function answeringSignal(
  waits: (environmentId: EnvironmentId) => ReadonlyArray<ForkWait>,
  tell: (environmentId: EnvironmentId, waitId: string) => void,
) {
  const toldAt = new Map<string, number>();
  return (before: AnswerDrafts, drafts: AnswerDrafts, now: number) => {
    for (const key of Object.keys(drafts)) {
      if (drafts[key] === before[key] || now - (toldAt.get(key) ?? -EVERY_MS) < EVERY_MS) continue;
      const [environmentId, , requestId] = JSON.parse(key) as [EnvironmentId, string, string];
      const question = waits(environmentId).find(
        ({ id, reason }) => reason === "agentQuestion" && id.endsWith(`:${requestId}`),
      );
      if (question === undefined) continue;
      toldAt.set(key, now);
      tell(environmentId, question.id);
    }
  };
}
