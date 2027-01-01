/**
 * Finds what a thread has to tell its owner right now: a question, a stop, or a result that nobody
 * has seen. It comes from the stored state alone, so it is also right after a restart.
 */
import {
  EnvironmentId,
  type RuntimeRequestId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ForkWait, ForkWaitReason } from "@t3tools/contracts/fork/waits";
import type { ThreadGuestMessage } from "@t3tools/contracts/guestShare";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import { projectThreadAwarenessV2, subagentUserWait } from "@t3tools/shared/agentAwareness";
import { AUTO_ANSWER } from "@t3tools/shared/fork/autoAnswer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import { isForGuest } from "./guestMailbox.ts";

const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;
const DAY_MS = 24 * HOUR_MS;

/** Most of these are over in a moment: full access allows a command, another message starts a turn. */
const QUESTION_READY_MS = SECOND_MS;
const STOP_READY_MS = 3 * SECOND_MS;
const RESULT_READY_MS = 5 * SECOND_MS;
/** Errors that pass by themselves are no news before this. */
const ERROR_READY_MS = HOUR_MS;

type Questions = ReadonlyArray<OrchestrationV2UserInputQuestion>;

export type ThreadNews = {
  readonly thread: OrchestrationV2ThreadShell;
  /** Stays the same for one event, so that a phone hears of it once. */
  readonly id: string;
  /** Before this, the event may still turn out to be none. */
  readonly readyAt: number;
  /** After this, it is no news for a phone that has not heard of it. */
  readonly staleAt: number;
} & (
  | {
      readonly kind: "question";
      readonly questions: Questions;
      /** When the agent goes on without an answer. */
      readonly goesOnAt: string | null;
    }
  | {
      readonly kind: "approval";
      readonly text: string;
      readonly goesOnAt: string | null;
      readonly approve: boolean;
    }
  /** Something that only the app can show, such as a form or a sign-in. */
  | { readonly kind: "card"; readonly text: string }
  | { readonly kind: "plan"; readonly markdown: string; readonly goesOnAt: string | null }
  | {
      readonly kind: "guests";
      /** All that waits for the owner, the oldest first. */
      readonly messages: ReadonlyArray<ThreadGuestMessage>;
      /** When the agent gets the first of them without the owner. */
      readonly goesOnAt: string | null;
    }
  | { readonly kind: "stop"; readonly wait: ForkWait }
  /** `forGuest` is a turn that a guest started, not the owner. */
  | { readonly kind: "failure"; readonly text: string; readonly forGuest: boolean }
  /** The agent went on without an answer, and can still get one. */
  | { readonly kind: "late"; readonly questions: Questions }
  | { readonly kind: "finished"; readonly markdown: string; readonly forGuest: boolean }
);

const STOPS: ReadonlySet<ForkWaitReason> = new Set([
  "accountUsedUp",
  "accountSignedOut",
  "backgroundCommand",
  "temporaryError",
]);

/** The rule that is asked for the state of a thread also writes a link, which nobody reads here. */
const HERE = EnvironmentId.make("here");

const millis = DateTime.toEpochMillis;
const requestNewsId = (requestId: string) => `request:${requestId}`;
const lateNewsId = (requestId: string) => `late:${requestId}`;
/** Named after the newest message, so that each one is news. */
export const guestNewsId = (guestMessageId: string) => `guests:${guestMessageId}`;

/** The request that the thread's news is about. */
export const requestOfNews = (newsId: string): string | null =>
  /^(?:request|late):(.+)$/s.exec(newsId)?.[1] ?? null;

function wasVisitedAfter({ lastVisitedAt }: OrchestrationV2ThreadShell, at: number): boolean {
  return lastVisitedAt != null && millis(lastVisitedAt) >= at;
}

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;

  const questionsOf = Effect.fnUntraced(function* (threadId: ThreadId, id: RuntimeRequestId) {
    const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["user_input_request"],
      turnItemRequestIds: [id],
    });
    return turnItems.flatMap((item) => (item.type === "user_input_request" ? item.questions : []));
  });

  /** What an agent wants from its owner before it goes on. */
  const requestNews = Effect.fnUntraced(function* (
    thread: OrchestrationV2ThreadShell,
    waits: ReadonlyArray<ForkWait>,
  ) {
    const request = thread.pendingRuntimeRequest;
    if (request === null || request.kind === "auth_refresh") return null;
    const id = requestNewsId(request.id);
    const since = millis(request.createdAt);
    const wait = waits.find((wait) => wait.id === id);
    const goesOnAt = wait?.goesOnAt ?? null;
    const base = { thread, id, readyAt: since + QUESTION_READY_MS, staleAt: since + 7 * DAY_MS };
    if (request.userOnly === true) {
      const { item } = yield* threads.getTurnItem({
        threadId: thread.id,
        itemId: TurnItemId.make(request.id),
      });
      const text =
        item?.type === "secret_request"
          ? `${item.label}: ${item.reason}`
          : item?.type === "link_request"
            ? item.reason
            : "The agent waits for you.";
      return { ...base, kind: "card", text } satisfies ThreadNews;
    }
    if (request.kind === "user_input") {
      const questions = yield* questionsOf(thread.id, request.id);
      return { ...base, kind: "question", questions, goesOnAt } satisfies ThreadNews;
    }
    const { turnItems } = yield* threads.getThreadRecords(thread.id, ["turnItems"], {
      turnItemTypes: ["approval_request"],
      turnItemRequestIds: [request.id],
    });
    const item = turnItems[0];
    const details = item?.type === "approval_request" ? [item.prompt, item.reason] : [];
    const text = details.filter(Boolean).join("\n") || "The agent asks for permission.";
    return {
      ...base,
      readyAt: since + RESULT_READY_MS,
      ...(request.kind === "mcp-elicitation" || request.kind === "dynamic_tool_call"
        ? { kind: "card", text }
        : { kind: "approval", text, goesOnAt, approve: wait?.step?.type === "allow" }),
    } satisfies ThreadNews;
  });

  /** Work in the background that only a person can finish, such as a sign-in. */
  const taskNews = (thread: OrchestrationV2ThreadShell): ThreadNews | null => {
    const task = (thread.pendingBackgroundTasks ?? []).findLast(
      ({ needsUserAction }) => needsUserAction === true,
    );
    if (task === undefined) return null;
    const { taskId, needsUserActionAt, description } = task;
    const since = Date.parse(needsUserActionAt ?? "") || millis(thread.updatedAt);
    return {
      thread,
      id: `task:${taskId}@${needsUserActionAt ?? ""}`,
      readyAt: since + STOP_READY_MS,
      staleAt: since + 7 * DAY_MS,
      kind: "card",
      text: description?.trim() || "The agent waits for you.",
    };
  };

  const guestNews = Effect.fnUntraced(function* (
    thread: OrchestrationV2ThreadShell,
    waits: ReadonlyArray<ForkWait>,
  ) {
    if ((thread.pendingGuestMessageCount ?? 0) === 0) return null;
    const { guestShare } = (yield* threads.getThreadRecords(thread.id, [])).thread;
    const messages = guestShare?.messages.filter(({ status }) => status === "pending") ?? [];
    const newest = messages.at(-1);
    if (newest === undefined) return null;
    const since = Date.parse(newest.submittedAt);
    const goesOnAt = waits.flatMap((wait) =>
      wait.reason === "guestMessage" && wait.goesOnAt !== null ? [wait.goesOnAt] : [],
    );
    return {
      thread,
      id: guestNewsId(newest.id),
      readyAt: since + STOP_READY_MS,
      staleAt: since + 7 * DAY_MS,
      kind: "guests",
      messages,
      goesOnAt: goesOnAt.sort()[0] ?? null,
    } satisfies ThreadNews;
  });

  const stopNews = (thread: OrchestrationV2ThreadShell, wait: ForkWait): ThreadNews | null => {
    if (wait.held === true) return null;
    const isError = wait.reason === "temporaryError";
    const since = Date.parse(isError ? (wait.failingSince ?? wait.since) : wait.since);
    return {
      thread,
      // Each new try is another wait, and the trouble stays the same.
      id: isError ? `error:${since}` : wait.id,
      readyAt: since + (isError ? ERROR_READY_MS : STOP_READY_MS),
      staleAt: since + 7 * DAY_MS,
      kind: "stop",
      wait,
    };
  };

  /** What the last turn ended with, as long as nobody has looked at the thread since. */
  const resultNews = Effect.fnUntraced(function* (
    thread: OrchestrationV2ThreadShell,
    waits: ReadonlyArray<ForkWait>,
  ) {
    const { latestRunId: runId, latestRunCompletedAt } = thread;
    const phase = projectThreadAwarenessV2({
      environmentId: HERE,
      project: { title: "" },
      thread,
    })?.phase;
    if (phase !== "completed" && phase !== "failed") return null;
    if (runId === null || latestRunCompletedAt == null) return null;
    const since = millis(latestRunCompletedAt);
    if (wasVisitedAfter(thread, since)) return null;
    const base = { thread, readyAt: since + RESULT_READY_MS, staleAt: since + DAY_MS };
    const { runs } = yield* threads.getThreadRecords(thread.id, ["runs"], { runIds: [runId] });
    const forGuest =
      runs[0] !== undefined && (yield* isForGuest(threads.getThreadRecords, runs[0]));
    if (phase === "failed") {
      const text = thread.lastError ?? "An error stopped the agent.";
      const id = `failed:${runId}`;
      return { ...base, id, kind: "failure", text, forGuest } satisfies ThreadNews;
    }
    if (thread.hasActionableProposedPlan) {
      const { plans } = yield* threads.getThreadRecords(thread.id, ["plans"]);
      const plan = plans.findLast(
        (entry) =>
          entry.kind === "proposed_plan" && entry.status === "active" && entry.runId === runId,
      );
      if (plan?.kind === "proposed_plan") {
        const id = `plan:${plan.id}`;
        const goesOnAt = waits.find((wait) => wait.id === id)?.goesOnAt ?? null;
        const { markdown } = plan;
        return { ...base, id, kind: "plan", markdown, goesOnAt } satisfies ThreadNews;
      }
    }
    const { messages } = yield* threads.getThreadRecords(thread.id, ["messages"], {
      messageRunIds: [runId],
      messageRoles: ["assistant"],
    });
    const markdown = messages.findLast(({ text }) => text.trim() !== "")?.text ?? "";
    const id = `finished:${runId}`;
    return { ...base, id, kind: "finished", markdown, forGuest } satisfies ThreadNews;
  });

  /** A question of a phone's notification that the agent answered by itself in the meantime. */
  const lateNews = Effect.fnUntraced(function* (
    thread: OrchestrationV2ThreadShell,
    requestId: string,
  ) {
    const { runtimeRequests } = yield* threads.getThreadRecords(thread.id, ["runtimeRequests"]);
    const request = runtimeRequests.find(({ id }) => id === requestId);
    if (request?.resolvedAt == null) return null;
    if (!Object.values(request.answers ?? {}).includes(AUTO_ANSWER)) return null;
    const since = millis(request.resolvedAt);
    const { latestUserAuthoredMessageAt: writtenAt } = thread;
    if (writtenAt != null && millis(writtenAt) >= since) return null;
    if (wasVisitedAfter(thread, since)) return null;
    return {
      thread,
      id: lateNewsId(requestId),
      readyAt: since,
      staleAt: since + DAY_MS,
      kind: "late",
      questions: yield* questionsOf(thread.id, request.id),
    } satisfies ThreadNews;
  });

  const agentNews = Effect.fnUntraced(function* (
    thread: OrchestrationV2ThreadShell,
    waits: ReadonlyArray<ForkWait>,
    told: ReadonlyArray<string>,
  ) {
    const stop = waits.find(({ reason }) => STOPS.has(reason));
    if (thread.lineage.relationshipToParent === "subagent") {
      // Its parent hears its questions and its result, and answers most of them.
      if (subagentUserWait(thread) !== null) {
        return (yield* requestNews(thread, waits)) ?? taskNews(thread);
      }
      return stop === undefined ? null : stopNews(thread, stop);
    }
    const needed = (yield* requestNews(thread, waits)) ?? taskNews(thread);
    if (needed !== null) return needed;
    if (stop !== undefined) return stopNews(thread, stop);
    const result = yield* resultNews(thread, waits);
    if (result !== null) return result;
    const asked = told.map(requestOfNews).find((requestId) => requestId !== null);
    return asked === undefined || asked === null ? null : yield* lateNews(thread, asked);
  });

  /**
   * What the thread says, and what its guests wrote. The two stand side by side on a phone, so
   * that no guest can hide the one with the other. `told` names what phones have of the first.
   */
  const newsOf = Effect.fn("pushNews.newsOf")(function* (
    threadId: ThreadId,
    waits: ReadonlyArray<ForkWait>,
    told: ReadonlyArray<string>,
  ) {
    const nothing = { agent: null, guests: null };
    const thread = yield* threads.getThreadShell(threadId);
    if (thread === null || thread.deletedAt !== null || thread.archivedAt !== null) return nothing;
    if (isSnoozed(thread, millis(yield* DateTime.now))) return nothing;
    if (isProviderNativeSubagentThread(thread)) return nothing;
    return {
      agent: yield* agentNews(thread, waits, told),
      guests: yield* guestNews(thread, waits),
    };
  });

  return { newsOf, questionsOf } as const;
});
