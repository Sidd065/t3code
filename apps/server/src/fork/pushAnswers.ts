/** Does what the owner tapped or typed in a notification, by the same commands as the apps. */
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkPushPostContent } from "@t3tools/contracts/fork/push";
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import { AUTO_ANSWER, lateAnswerText } from "@t3tools/shared/fork/autoAnswer";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ForkWaits from "./ForkWaits.ts";
import type * as pushNews from "./pushNews.ts";
import { guestNewsId, requestOfNews } from "./pushNews.ts";
import { numberedOption } from "./pushText.ts";
import * as waitActions from "./waitActions.ts";

type Act = Extract<ForkPushPostContent, { readonly type: "act" }>;
type Question = OrchestrationV2UserInputQuestion;

/** Why an answer did not count, in words for the owner. */
export class PushAnswerRefused extends Schema.TaggedError<PushAnswerRefused>()(
  "PushAnswerRefused",
  { message: Schema.String },
) {}

const refused = (message: string) => new PushAnswerRefused({ message });

const BY_OWNER = { createdBy: "user", creationSource: "mobile" } as const;

interface Picked {
  /** What the agent's tool gets. */
  readonly value: string | ReadonlyArray<string>;
  /** The same in a sentence. */
  readonly words: string;
}

/** The options that a typed answer names, by number or by name, or null for an answer of its own. */
function namedOptions(
  { options, multiSelect }: Question,
  text: string,
): ReadonlyArray<Question["options"][number]> | null {
  const find = (part: string) => {
    const name = part.trim().toLowerCase();
    const byNumber = /^\d+\.?$/.test(name) ? options[Number.parseInt(name, 10) - 1] : undefined;
    return (
      byNumber ??
      options.find(({ label }, index) =>
        [label, numberedOption(label, index)].some((known) => known.toLowerCase() === name),
      )
    );
  };
  const whole = find(text);
  if (whole !== undefined) return [whole];
  if (multiSelect !== true) return null;
  const parts = text.split(/[,;\s]+/).filter(Boolean);
  const found = parts.map(find);
  return found.every((option) => option !== undefined) && found.length > 0 ? found : null;
}

export const make = Effect.fn("pushAnswers.make")(function* (
  questionsOf: Effect.Success<typeof pushNews.make>["questionsOf"],
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const waits = yield* ForkWaits.ForkWaits;
  const actions = yield* waitActions.make;

  /** The same answer posted twice has the same ids, and counts once. */
  const send = Effect.fnUntraced(function* (threadId: ThreadId, id: string, text: string) {
    const thread = yield* threads.getThreadShell(threadId);
    if (thread === null) return yield* refused("The thread was deleted.");
    yield* threads.sendToThread({
      projectId: thread.projectId,
      threadId,
      commandId: CommandId.make(`command:notification:${id}`),
      messageId: MessageId.make(`message:notification:${id}`),
      text,
      attachments: [],
      mode: "auto",
      ...BY_OWNER,
    });
  });

  const answerQuestion = Effect.fnUntraced(function* (
    { threadId, id }: Act,
    requestId: string,
    pick: (question: Question) => Picked | null,
  ) {
    const { runtimeRequests } = yield* threads.getThreadRecords(threadId, ["runtimeRequests"]);
    const request = runtimeRequests.find((entry) => entry.id === requestId);
    if (request === undefined) return yield* refused("The agent does not ask this any more.");
    const [question, ...others] = yield* questionsOf(threadId, request.id);
    if (question === undefined || others.length > 0) {
      return yield* refused("Open the app to answer this.");
    }
    const picked = pick(question);
    if (picked === null) return yield* refused("Pick one of the options.");
    if (request.status === "pending") {
      return yield* threads.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`command:notification:${id}`),
        threadId,
        requestId: request.id,
        answers: { [question.id]: picked.value },
        ...BY_OWNER,
      });
    }
    // The agent went on by itself, and a message still tells it what the owner wants.
    if (Object.values(request.answers ?? {}).includes(AUTO_ANSWER)) {
      return yield* send(threadId, id, lateAnswerText([question], picked.words));
    }
    return yield* refused("This question already has an answer.");
  });

  const choose = (input: Act, requestId: string, index: number) =>
    answerQuestion(input, requestId, ({ options }) => {
      const option = options[index];
      return option === undefined
        ? null
        : { value: option.value ?? option.label, words: option.label };
    });

  const write = (input: Act, requestId: string, text: string) =>
    answerQuestion(input, requestId, (question) => {
      const named = namedOptions(question, text);
      if (named === null) {
        return question.allowCustomAnswer === false ? null : { value: text, words: text };
      }
      const values = named.map(({ value, label }) => value ?? label);
      const words = named.map(({ label }) => label).join(", ");
      return { value: question.multiSelect === true ? values : values[0]!, words };
    });

  const decide = Effect.fnUntraced(function* (
    { threadId, id }: Act,
    requestId: string,
    decision: "accept" | "decline",
  ) {
    const { runtimeRequests } = yield* threads.getThreadRecords(threadId, ["runtimeRequests"], {
      runtimeRequestStatuses: ["pending"],
    });
    const request = runtimeRequests.find((entry) => entry.id === requestId);
    if (request === undefined) return yield* refused("The agent does not ask this any more.");
    yield* threads.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make(`command:notification:${id}`),
      threadId,
      requestId: request.id,
      decision,
      ...BY_OWNER,
    });
  });

  const implementPlan = Effect.fnUntraced(function* ({ threadId, alertId }: Act) {
    const { thread, plans } = yield* threads.getThreadRecords(threadId, ["plans"]);
    const plan = plans.find(({ id, status }) => alertId === `plan:${id}` && status === "active");
    if (plan === undefined) return yield* refused("There is a newer plan, or it is done.");
    yield* actions.implementPlan(thread, plan, "owner");
  });

  /** Only what the notification showed. Later messages have an alert of their own. */
  const answerGuests = Effect.fnUntraced(function* ({ threadId, alertId }: Act, send: boolean) {
    const { thread } = yield* threads.getThreadRecords(threadId, []);
    const messages = thread.archivedAt === null ? (thread.guestShare?.messages ?? []) : [];
    const newest = messages.findIndex(({ id }) => alertId === guestNewsId(id));
    const waiting = messages.slice(0, newest + 1).filter(({ status }) => status === "pending");
    if (waiting.length === 0) return yield* refused("This does not wait for you any more.");
    for (const message of waiting) {
      yield* send
        ? actions.sendGuestMessage(threadId, message, "owner")
        : actions.dismissGuestMessage(threadId, message.id);
    }
  });

  const run = Effect.fnUntraced(function* (input: Act) {
    const { threadId, alertId, id, action } = input;
    if (action.type === "wait") return yield* waits.act(action.wait);
    if (action.type === "implementPlan") return yield* implementPlan(input);
    if (action.type === "guests") return yield* answerGuests(input, action.send);
    const requestId = requestOfNews(alertId);
    if (requestId === null) {
      return yield* action.type === "write"
        ? send(threadId, id, action.text)
        : refused("The agent does not ask this any more.");
    }
    switch (action.type) {
      case "write":
        return yield* write(input, requestId, action.text);
      case "choose":
        return yield* choose(input, requestId, action.option);
      case "decide":
        return yield* decide(input, requestId, action.decision);
    }
  });

  /** Null when it is done, otherwise the reason why not. */
  const act = Effect.fn("pushAnswers.act")(function* (input: Act) {
    return yield* run(input).pipe(
      Effect.as(null),
      Effect.timeout("30 seconds"),
      Effect.catchTags({
        PushAnswerRefused: ({ message }) => Effect.succeed(message),
        ForkWaitError: ({ message }) => Effect.succeed(message),
      }),
      Effect.catch((cause) =>
        Effect.logWarning("fork.notification-answer-refused", { cause }).pipe(
          Effect.as(
            userFacingDispatchErrorMessage(cause) ?? "It did not work. The server's log says why.",
          ),
        ),
      ),
    );
  });

  return { act } as const;
});
