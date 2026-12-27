/** Puts a thread's news into words for a notification, with what one tap can do about it. */
import type { ForkPushAction, ForkPushMessage } from "@t3tools/contracts/fork/push";
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import { waitButtons, waitText, type WaitWords } from "@t3tools/shared/fork/waitText";
import { truncate } from "@t3tools/shared/String";

import { plainText } from "./plainText.ts";
import type { ThreadNews } from "./pushNews.ts";

/** Android cuts longer texts. */
const TEXT_MAX = 1000;
/** Google takes 4096 bytes, and encryption makes a third more out of these. */
const CONTENT_MAX_BYTES = 2700;
/** Android shows no more of them. */
const BUTTONS_MAX = 3;
/** A longer label is cut on a phone, so it gets the number that it has in the text. */
const LABEL_FITS = 14;
const CHOICES_MAX = 8;

type Shown = Extract<ForkPushMessage, { readonly type: "show" }>;
export type PushText = Pick<Shown, "channel" | "title" | "text" | "buttons" | "reply">;
type Button = Shown["buttons"][number];
type Question = OrchestrationV2UserInputQuestion;

const REPLY = { label: "Reply", choices: [] } as const;

const lines = (...parts: ReadonlyArray<string>) => parts.filter(Boolean).join("\n");

/** How a button or a suggestion names an option that is too long for it. */
export const numberedOption = (label: string, index: number) =>
  `${index + 1}. ${truncate(label, 40)}`;

/** The options as a list, with what each means if there is room for it. */
const optionLines = ({ options }: Question, explained: boolean) =>
  options.map(({ label, description }, index) =>
    explained && description !== label
      ? `${index + 1}. ${label}: ${description}`
      : `${index + 1}. ${label}`,
  );

function questionText(questions: ReadonlyArray<Question>, foot: string): string {
  const write = (explained: boolean) =>
    questions.flatMap((question) => [question.question, ...optionLines(question, explained)]);
  const texts = [write(true), write(false)].map((parts) => lines(...parts, foot));
  const fitting = texts.find((text) => text.length <= TEXT_MAX);
  if (fitting !== undefined) return fitting;
  return lines(truncate(lines(...write(false)), TEXT_MAX - foot.length - 1), foot);
}

/** What can be tapped or typed for a single question. Several need the app. */
function questionButtons([question, second]: ReadonlyArray<Question>): Pick<
  PushText,
  "buttons" | "reply"
> {
  if (question === undefined || second !== undefined) return { buttons: [], reply: null };
  const { options, multiSelect, allowCustomAnswer } = question;
  const labels = options.map(({ label }) => label.replace(/\s*\(recommended\)\s*$/i, ""));
  const isShort = labels.every((label) => label.length <= LABEL_FITS);
  const buttons = labels.map((label, option): Button => ({
    label: isShort ? label : numberedOption(label, option),
    action: { type: "choose", option },
  }));
  if (multiSelect === true) {
    return { buttons: [], reply: { label: "Reply, like “1, 3”", choices: [] } };
  }
  if (buttons.length === BUTTONS_MAX) return { buttons, reply: null };
  const shown = buttons.slice(0, BUTTONS_MAX - 1);
  const choices = options.map(({ label }, index) => numberedOption(label, index));
  const others = choices.slice(shown.length, shown.length + CHOICES_MAX);
  if (others.length > 0) return { buttons: shown, reply: { label: "Other…", choices: others } };
  return { buttons: shown, reply: allowCustomAnswer === false ? null : REPLY };
}

function decide(decision: "accept" | "decline", label: string): Button {
  return { label, action: { type: "decide", decision } };
}

function write(news: ThreadNews, words: WaitWords): PushText {
  const titled = (kind: string) => `${kind} · ${news.thread.title}`;
  switch (news.kind) {
    case "question": {
      const { questions, goesOnAt } = news;
      const foot =
        goesOnAt === null
          ? ""
          : `Without an answer, it continues ${words.at(goesOnAt)} with what it recommends.`;
      return {
        channel: "needsYou",
        title: titled("Question"),
        text: questionText(questions, foot),
        ...questionButtons(questions),
      };
    }
    case "approval":
      return {
        channel: "needsYou",
        title: titled("Permission"),
        text: lines(
          news.text,
          news.goesOnAt === null
            ? ""
            : `Without an answer, it counts as refused ${words.at(news.goesOnAt)}.`,
        ),
        buttons: [decide("accept", "Allow"), decide("decline", "Decline")],
        reply: null,
      };
    case "card":
      return {
        channel: "needsYou",
        title: titled("Needs you"),
        text: news.text,
        buttons: [],
        reply: null,
      };
    case "plan": {
      const foot =
        news.goesOnAt === null ? "" : `It counts as approved ${words.at(news.goesOnAt)}.`;
      return {
        channel: "needsYou",
        title: titled("Plan"),
        text: lines(truncate(plainText(news.markdown), TEXT_MAX - foot.length - 1), foot),
        buttons: [{ label: "Implement", action: { type: "implementPlan" } }],
        reply: REPLY,
      };
    }
    case "stop": {
      const { wait } = news;
      const { title, detail } = waitText(wait, words);
      const buttons = waitButtons(wait, words).flatMap(({ label, action }): Array<Button> => {
        if (action.type === "takeBack") return [];
        const act: ForkPushAction = { type: "wait", wait: { waitId: wait.id, action } };
        return [{ label, action: act }];
      });
      return {
        channel: "stopped",
        title: titled("Stopped"),
        text: `${title}. ${detail}`,
        buttons: buttons.slice(0, BUTTONS_MAX),
        reply: null,
      };
    }
    case "failure":
      return {
        channel: "stopped",
        title: titled("Stopped"),
        text: news.text,
        buttons: [],
        reply: REPLY,
      };
    case "late":
      return {
        channel: "needsYou",
        title: titled("Continued without you"),
        text: questionText(
          news.questions,
          "The agent continued without an answer. You can still give one.",
        ),
        ...questionButtons(news.questions),
      };
    case "finished":
      return {
        channel: "finished",
        title: titled("Finished"),
        text: plainText(news.markdown) || "The agent is done.",
        buttons: [],
        reply: REPLY,
      };
  }
}

const bytesOf = (text: PushText) => Buffer.byteLength(JSON.stringify(text));

/** The words of the news, short enough for Google and for Android. */
export function pushText(news: ThreadNews, words: WaitWords): PushText {
  const { title: fullTitle, text: fullText, ...rest } = write(news, words);
  const title = truncate(fullTitle, 150);
  let text = truncate(fullText, TEXT_MAX);
  // A script such as Hindi takes three bytes for each letter.
  while (text.length > 50 && bytesOf({ title, text, ...rest }) > CONTENT_MAX_BYTES) {
    text = truncate(text, Math.floor(text.length * 0.8));
  }
  return { title, text, ...rest };
}
