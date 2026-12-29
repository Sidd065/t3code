/**
 * Reads what stopped a thread and plans how it goes on: `ForkWaits` waits, and then does it. A plan
 * comes from the stored state alone, so a restart or a changed setting only means a new look.
 */
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkThreadMove, ForkThreadRule } from "@t3tools/contracts/fork/accounts";
import type { ForkWaitCategory } from "@t3tools/contracts/fork/settings";
import type { ForkWait } from "@t3tools/contracts/fork/waits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { offersModel, roomFor } from "@t3tools/shared/fork/accounts";
import { isRunningTask } from "@t3tools/shared/fork/backgroundTasks";
import { guestsMayReach } from "@t3tools/shared/fork/shares";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isActiveRun, isNativeMaintenanceCommand } from "../orchestration-v2/CommandPolicy.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { queuedRunsInDeliveryOrder } from "../orchestration-v2/QueuedRunOrder.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { retryPause } from "./failureKind.ts";
import * as ForkAccounts from "./ForkAccounts.ts";
import type { ForkDocumentWriteError } from "./ForkDocument.ts";
import * as ForkSettings from "./ForkSettings.ts";
import * as ForkThreadRules from "./ForkThreadRules.ts";
import { type GoOnPlan, goOnPlan } from "./goOnPlan.ts";
import { isForGuest } from "./guestMailbox.ts";
import { isOwnContinuation } from "./ownContinuation.ts";
import { executedRuns, type Stop, stopsInARow, whatHelps, workedBefore } from "./stops.ts";
import * as waitActions from "./waitActions.ts";

const MINUTE_MS = 60_000;
/** Enough to count a night of retries, and to find what came before them. */
const RECENT_RUNS = 40;
/** Longer than any limit lasts. After that nobody expects a thread to start again by itself. */
const FORGOTTEN_MS = 14 * 24 * 60 * MINUTE_MS;
/** How long the parent of a delegated thread waits for it, before it hears about the failure. */
const PARENT_WAITS_MS = 60 * MINUTE_MS;
/** How long a thread rests that left the archive, so that its owner can look at it first. */
const REST_MS = 10 * MINUTE_MS;

export type PlanError = waitActions.WaitActionError | ForkDocumentWriteError;

export interface PlannedWait extends ForkWait {
  /** The run that stopped, or the last one. */
  readonly runId?: RunId;
  /** The account ran out of room or of its sign-in, which also stops its other threads. */
  readonly othersFollow?: true;
  /** Does `step` now, or goes on with `selection` instead. */
  readonly goOn: (
    selection: ModelSelection | undefined,
    by: "owner" | "server",
  ) => Effect.Effect<void, PlanError>;
}

/** Something to do at once, which nobody has to decide. */
export interface Chore {
  readonly id: string;
  readonly run: Effect.Effect<void, PlanError>;
}

export interface ThreadPlan {
  readonly waits: ReadonlyArray<PlannedWait>;
  readonly chores: ReadonlyArray<Chore>;
}

export interface PlanInput {
  readonly threadId: ThreadId;
  /** The waits that the owner stopped. */
  readonly held: (waitId: string) => boolean;
  /** Runs whose session refused to end because something still runs in it. */
  readonly busy: (runId: RunId) => boolean;
  /** When the owner last wrote at the answer to a question, or 0. */
  readonly answeringAt: (waitId: string) => number;
  /** When the thread left the archive, or 0. Nobody saw it there, so its waits start anew. */
  readonly backAt: number;
}

/** Until when a thread rests whose stop is older than its return. 0: it does not. */
const restsUntil = ({ backAt }: PlanInput, ...causes: ReadonlyArray<number>) =>
  backAt > Math.max(...causes) ? backAt + REST_MS : 0;

/** Whether the run goes on by itself, and early enough for a parent that waits for its result. */
export const goesOnSoon = ({ waits }: ThreadPlan, runId: RunId): boolean =>
  waits.some(
    (wait) =>
      wait.runId === runId &&
      wait.goesOnAt !== null &&
      Date.parse(wait.goesOnAt) - Date.parse(wait.failingSince ?? wait.since) <= PARENT_WAITS_MS,
  );

type Records = ProjectionStore.ProjectionRecords<"runs" | "runtimeRequests" | "providerThreads">;
type EndedRun = OrchestrationV2Run & { readonly completedAt: DateTime.Utc };
type Accounts = ReadonlyArray<ServerProvider>;

const NOTHING_TO_DO: ThreadPlan = { waits: [], chores: [] };

const millis = DateTime.toEpochMillis;
const iso = (epochMillis: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMillis));
const isoOrNull = (epochMillis: number | null) => (epochMillis === null ? null : iso(epochMillis));
const heldMark = (held: boolean) => (held ? ({ held: true } as const) : {});

const accountOf = (accounts: Accounts, id: ProviderInstanceId | undefined) =>
  accounts.find(({ instanceId }) => instanceId === id);
const nameOf = (accounts: Accounts, id: ProviderInstanceId) =>
  accountOf(accounts, id)?.displayName ?? id;

function describeTask({ kind, description, taskId }: OrchestrationV2PendingBackgroundTask): string {
  const text = description?.trim();
  return text ? text : `${kind.replaceAll("_", " ")} ${taskId}`;
}

/** What is worth a wait before the session ends. A timer comes back, or the agent sets it again. */
function runningIn({ tasks }: waitActions.EndingSession, isBusy: boolean): ReadonlyArray<string> {
  const running = tasks.filter(isRunningTask).map(describeTask);
  return running.length === 0 && isBusy ? ["background work"] : running;
}

/** The session that ends when the thread goes on with `selection`, and what is open in it. */
function endingSession(
  { thread, providerThreads }: Records,
  accounts: Accounts,
  selection: ModelSelection,
): waitActions.EndingSession | null {
  const from = providerThreads.find(({ id }) => id === thread.activeProviderThreadId);
  if (from?.providerSessionId == null || from.providerInstanceId === selection.instanceId) {
    return null;
  }
  const history = accountOf(accounts, from.providerInstanceId)?.continuation?.groupKey;
  const next = accountOf(accounts, selection.instanceId)?.continuation?.groupKey;
  // Another provider starts a session of its own, and the old one keeps what it runs.
  if (history === undefined || history !== next) return null;
  return { id: from.providerSessionId, tasks: from.pendingBackgroundTasks ?? [] };
}

/** The same model on the other account, or what the thread uses there when that has no such model. */
function alongTo(
  selection: ModelSelection,
  to: ModelSelection,
  accounts: Accounts,
): ModelSelection {
  const old = accountOf(accounts, selection.instanceId);
  const next = accountOf(accounts, to.instanceId);
  return old !== undefined && old.driver === next?.driver && offersModel(next, selection.model)
    ? { ...selection, instanceId: to.instanceId }
    : to;
}

/** What a queued message runs on once the thread left the account that it was written for. */
function followThread(
  queued: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
  accounts: Accounts,
): ModelSelection {
  let selection = queued.modelSelection;
  for (const run of runs) {
    if (!isOwnContinuation(run)) continue;
    const from = runs.find(({ id }) => id === run.manualContinuationOfRunId)?.providerInstanceId;
    const to = run.modelSelection;
    if (from !== selection.instanceId || from === to.instanceId) continue;
    // A message that came after the move names the old account on purpose.
    if (millis(queued.requestedAt) > millis(run.requestedAt)) continue;
    selection = alongTo(selection, to, accounts);
  }
  return selection;
}

/** T3 Code picks the account of these when they start, or does not let anybody change them. */
const isFixed = (message: OrchestrationV2ConversationMessage) =>
  message.followsThreadSelection === true ||
  message.notification !== undefined ||
  message.delegatedCompletion !== undefined ||
  message.context?.guest !== undefined ||
  message.text.trim().length === 0;

/** How a thread goes on after a failure. */
interface Way {
  readonly reason: "temporaryError" | "accountUsedUp" | "accountSignedOut";
  /** From when on the thread goes on by itself. Null: only when the owner says so. */
  readonly leavesAt: number | null;
  /** The plan with another such time, because something else has to end first. */
  readonly plan: (leavesAt: number | null) => GoOnPlan;
  /** The thread leaves without a question, so the other threads still ask theirs. */
  readonly unasked?: boolean;
}

export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ForkSettings.ForkSettings;
  const marks = yield* ForkAccounts.ForkAccounts;
  const rules = yield* ForkThreadRules.ForkThreadRules;
  const actions = yield* waitActions.make;

  /** When a stop of this kind has waited long enough. Null: it waits for the owner. */
  const dueAt = Effect.fnUntraced(function* (category: ForkWaitCategory, since: number) {
    const minutes = (yield* settings.get).waits[category];
    if (minutes === null) return null;
    return Math.max(since, yield* settings.waitSince(category)) + minutes * MINUTE_MS;
  });

  /** The accounts that the threads of a project may use. */
  const accountsOf = Effect.fnUntraced(function* (
    projectId: OrchestrationV2AppThread["projectId"],
  ) {
    const current = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (current === null) return [];
    return (yield* registry.getProviders).filter(({ instanceId }) =>
      resolveProjectProviderInstanceEnabled(current, projectId, instanceId),
    );
  });

  const isForgotten = (since: DateTime.Utc) =>
    Effect.map(DateTime.now, (now) => millis(now) - millis(since) > FORGOTTEN_MS);

  const endMove = (threadId: ThreadId) => rules.move(new Map([[threadId, null]]));

  const planRequests = Effect.fnUntraced(function* (
    thread: OrchestrationV2AppThread,
    requests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
    { held, answeringAt }: PlanInput,
  ) {
    const waits: Array<PlannedWait> = [];
    const chores: Array<Chore> = [];
    for (const request of requests) {
      if (yield* isForgotten(request.createdAt)) continue;
      if (request.responseCapability.type === "not_resumable") continue;
      if (request.kind === "dynamic_tool_call" || request.kind === "auth_refresh") continue;
      const isQuestion = request.kind === "user_input";
      // A form of an MCP server waits for the owner like a question, but nobody else can fill it in.
      const isForm = request.kind === "mcp-elicitation";
      if (!isQuestion && !isForm && thread.runtimeMode === "full-access") {
        chores.push({
          id: `allow:${request.id}`,
          run: actions.decide(thread.id, request, "accept"),
        });
        continue;
      }
      const id = `request:${request.id}`;
      const reason = isQuestion || isForm ? "agentQuestion" : "permissionRequest";
      const since = millis(request.createdAt);
      const due = yield* dueAt(reason, Math.max(since, answeringAt(id)));
      if (due === null) continue;
      waits.push({
        id,
        threadId: thread.id,
        reason,
        since: iso(since),
        goesOnAt: held(id) ? null : iso(due),
        step: { type: isQuestion ? "answer" : "decline" },
        ...heldMark(held(id)),
        goOn: () =>
          isQuestion
            ? actions.answer(thread.id, request)
            : actions.decide(thread.id, request, "decline"),
      });
    }
    return { waits, chores } satisfies ThreadPlan;
  });

  /** What guests wrote, as far as it may reach the agent without the owner. */
  const planGuests = Effect.fnUntraced(function* (
    thread: OrchestrationV2AppThread,
    input: PlanInput,
  ) {
    const waiting = thread.guestShare?.messages.filter(({ status }) => status === "pending") ?? [];
    if (waiting.length === 0) return [];
    if (!guestsMayReach(yield* accountsOf(thread.projectId), thread.modelSelection)) return [];
    const waits: Array<PlannedWait> = [];
    for (const message of waiting) {
      const { submittedAt } = message;
      const since = Date.parse(submittedAt);
      const due = yield* dueAt("guestMessage", Math.max(since, input.backAt));
      if (due === null || (yield* isForgotten(DateTime.makeUnsafe(since)))) continue;
      const id = `guest:${message.id}`;
      const held = input.held(id);
      waits.push({
        id,
        threadId: thread.id,
        reason: "guestMessage",
        since: submittedAt,
        goesOnAt: held ? null : iso(Math.max(due, restsUntil(input, since))),
        step: { type: "allow" },
        ...heldMark(held),
        goOn: (_selection, by) => actions.sendGuestMessage(thread.id, message, by),
      });
    }
    return waits;
  });

  /** The way off an account that is used up or signed out. */
  const wayOffAccount = Effect.fnUntraced(function* (input: {
    readonly records: Records;
    readonly row: ReadonlyArray<Stop>;
    readonly stop: Stop;
    readonly first: Stop;
    readonly usedUp: boolean;
    readonly accounts: Accounts;
    readonly rule: ForkThreadRule | undefined;
    readonly since: number;
    readonly held: boolean;
    readonly now: number;
  }) {
    const { records, stop, first, accounts, rule, held, now } = input;
    const { thread, runs, providerThreads } = records;
    const { run } = stop;
    const { providerInstanceId: instanceId, modelSelection: failed } = run;
    const account = accountOf(accounts, instanceId);
    yield* input.usedUp
      ? marks.usedUp({ selection: failed, at: stop.at, resetAt: stop.resetAt })
      : marks.signedOut({
          instanceId,
          at: stop.at,
          credential: account?.usageLimits?.credentialFingerprint,
        });
    const present = yield* marks.get;
    const { accounts: lists } = yield* settings.get;
    const reason = input.usedUp ? "accountUsedUp" : "accountSignedOut";
    const due = yield* dueAt(reason, input.since);

    const picked = rule?.move?.to ?? thread.modelSelection;
    const choice = { accounts, lists, marks: present, now };
    const isExpected = rule?.move !== undefined && roomFor(choice, picked)?.kind === "ready";
    const followed = Date.parse(present[instanceId]?.followUntil ?? "") > now;
    const cameFrom = isOwnContinuation(first.run)
      ? runs.find(({ id }) => id === first.run.manualContinuationOfRunId)?.providerInstanceId
      : undefined;
    // The thread left another account a moment ago, or its first message was refused. Nothing is
    // lost by a change then, so it does not wait. A conversation from outside has its past already.
    const isNew =
      thread.historyOrigin !== "v1_import" && executedRuns(runs).at(-1)?.id === first.run.id;
    const cameAlong = cameFrom !== undefined && cameFrom !== instanceId;
    const movesOn = due !== null && (isNew || cameAlong) && !workedBefore(first);
    return {
      reason,
      leavesAt: isExpected ? input.since : held ? null : followed || movesOn ? stop.at : due,
      unasked: movesOn,
      plan: (leavesAt) =>
        goOnPlan({
          ...choice,
          failed,
          failedAt: stop.at,
          driver:
            providerThreads.find(({ id }) => id === run.providerThreadId)?.driver ??
            account?.driver,
          pause: retryPause(input.row.length),
          picked,
          rule,
          leavesAt,
        }),
    } satisfies Way;
  });

  const planFailure = Effect.fnUntraced(function* (
    input: PlanInput,
    records: Records,
    run: EndedRun,
    rule: ForkThreadRule | undefined,
  ) {
    const { thread, runs } = records;
    const executed = executedRuns(runs);
    const { turnItems, messages } = yield* projections.getThreadRecords(
      thread.id,
      ["turnItems", "messages"],
      {
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
        turnItemRunIds: executed.flatMap(({ id, status }) => (status === "failed" ? [id] : [])),
        messageIds: [run.userMessageId],
      },
    );
    // "Continue" would send an agent to work that nobody asked for after `/compact`.
    if (messages.some(isNativeMaintenanceCommand)) return NOTHING_TO_DO;
    if (yield* projections.hasRunInterruptRequest(thread.id, run.id)) return NOTHING_TO_DO;

    const now = millis(yield* DateTime.now);
    const accounts = yield* accountsOf(thread.projectId);
    const account = accountOf(accounts, run.providerInstanceId);
    const row = stopsInARow(executed, turnItems, account, now);
    const stop = row[0];
    const first = row.at(-1);
    const kind = whatHelps(row);
    if (stop === undefined || first === undefined || kind === null) return NOTHING_TO_DO;

    const move = rule?.move;
    const picked = move?.to ?? thread.modelSelection;
    const passes = kind !== "usedUp" && kind !== "signedOut";
    // A message that the account refused as well neither prolongs the wait nor ends its hold.
    const { at: stoppedAt, run: stoppedRun } = passes ? stop : first;
    const id = `${passes ? "retry" : "account"}:${stoppedRun.id}`;
    // A move starts the waits anew.
    const movedAt = move === undefined ? 0 : Date.parse(move.at);
    const since = Math.max(stoppedAt, input.backAt, movedAt);
    const rest = restsUntil(input, stop.at, movedAt);
    const leaves = move !== undefined && picked.instanceId !== run.providerInstanceId;
    const way: Way = passes
      ? {
          reason: "temporaryError",
          leavesAt: leaves ? since : input.held(id) ? null : stop.at + retryPause(row.length),
          plan: (at) => ({ at, selection: picked, freeAt: null, takeOver: null }),
        }
      : yield* wayOffAccount({
          records,
          row,
          stop,
          first,
          usedUp: kind === "usedUp",
          accounts,
          rule,
          since,
          held: input.held(id),
          now,
        });

    const isBusy = input.busy(run.id);
    const inTheWay = (selection: ModelSelection | null) => {
      const session = selection === null ? null : endingSession(records, accounts, selection);
      return session !== null && (session.tasks.length > 0 || isBusy) ? session : null;
    };
    const forGuest = yield* isForGuest(projections.getThreadRecords, run);
    const needsOwner = ({ selection }: GoOnPlan) =>
      forGuest && selection !== null && !guestsMayReach(accounts, selection);
    const rested = (leavesAt: number | null): GoOnPlan => {
      const next = way.plan(leavesAt === null ? null : Math.max(leavesAt, rest));
      return next.at === null ? next : { ...next, at: Math.max(next.at, rest) };
    };
    const planFrom = (leavesAt: number | null): GoOnPlan => {
      const next = rested(leavesAt);
      if (!needsOwner(next)) return next;
      const stays = rested(null);
      return needsOwner(stays) ? { ...stays, at: null } : stays;
    };
    let plan = planFrom(way.leavesAt);
    let waitId = id;
    let reason: ForkWait["reason"] = way.reason;
    const session = inTheWay(plan.selection);
    const running = session === null ? [] : runningIn(session, isBusy);
    if (running.length > 0) {
      // Leaving the account would end work that still runs in the background, which waits as well.
      const workId = `background:${stoppedRun.id}`;
      const endsAt = input.held(workId) ? null : yield* dueAt("backgroundCommand", since);
      if (plan.at !== null && plan.at <= now) {
        waitId = workId;
        reason = "backgroundCommand";
      }
      plan = planFrom(
        endsAt === null || way.leavesAt === null ? null : Math.max(way.leavesAt, endsAt),
      );
    }
    if (rest > 0 && plan.takeOver?.instanceId === run.providerInstanceId) {
      // A hold until the account works again is over, and one from now on is for the owner.
      waitId = `rest:${stoppedRun.id}`;
      if (input.held(waitId)) plan = { ...plan, at: null };
    }

    const goOn = Effect.fnUntraced(function* (selection?: ModelSelection) {
      const chosen = selection ?? plan.selection ?? picked;
      const name = nameOf(accounts, run.providerInstanceId);
      const [back, gone] = {
        usedUp: [`${name} has room again.`, `${name} is used up.`],
        signedOut: [`${name} is signed in again.`, `The sign-in of ${name} no longer works.`],
        busy: [`${name} was busy.`, `${name} was busy.`],
        temporary: ["An error stopped the agent.", "An error stopped the agent."],
        unclear: ["An error stopped the agent.", "An error stopped the agent."],
      }[kind];
      const summary =
        chosen.instanceId === run.providerInstanceId
          ? `${back} Continued.`
          : `${gone} Continued with ${nameOf(accounts, chosen.instanceId)}.`;
      yield* actions.goOn({ run, selection: chosen, ends: inTheWay(chosen), summary });
      // Where the thread goes now is where it stays, also when the move named a full account.
      if (move !== undefined) yield* endMove(thread.id);
    });
    return {
      waits: [
        {
          id: waitId,
          threadId: thread.id,
          runId: run.id,
          reason,
          since: iso(stoppedAt),
          instanceId: run.providerInstanceId,
          goesOnAt: isoOrNull(plan.at),
          step: plan.selection === null ? null : { type: "goOn", selection: plan.selection },
          ...(plan.takeOver === null ? {} : { takeOver: plan.takeOver }),
          ...(plan.freeAt === null ? {} : { instanceFreeAt: iso(plan.freeAt) }),
          ...heldMark(input.held(waitId)),
          ...(needsOwner(rested(way.leavesAt)) ? { guest: true } : {}),
          ...(running.length === 0 ? {} : { running }),
          ...(passes ? { attempt: row.length, failingSince: iso(first.at) } : {}),
          ...(passes || move !== undefined || way.unasked === true ? {} : { othersFollow: true }),
          goOn,
        },
      ],
      chores: [],
    } satisfies ThreadPlan;
  });

  /** A plan that the last turn proposed, and that nobody approved. */
  const planApproval = Effect.fnUntraced(function* (
    input: PlanInput,
    thread: OrchestrationV2AppThread,
    run: EndedRun,
  ) {
    const endedAt = millis(run.completedAt);
    const since = Math.max(endedAt, input.backAt);
    const due = yield* dueAt("planApproval", since);
    if (due === null) return NOTHING_TO_DO;
    const { plans } = yield* projections.getThreadRecords(thread.id, ["plans"]);
    const plan = plans.find(
      ({ kind, status, runId }) =>
        kind === "proposed_plan" && status === "active" && runId === run.id,
    );
    if (plan === undefined) return NOTHING_TO_DO;
    const id = `plan:${plan.id}`;
    return {
      waits: [
        {
          id,
          threadId: thread.id,
          runId: run.id,
          reason: "planApproval",
          since: iso(since),
          goesOnAt: input.held(id) ? null : iso(Math.max(due, restsUntil(input, endedAt))),
          step: { type: "implementPlan" },
          ...heldMark(input.held(id)),
          goOn: (_selection, by) => actions.implementPlan(thread, plan, by),
        },
      ],
      chores: [],
    } satisfies ThreadPlan;
  });

  /** When the last turn ended that the thread's work in the background did not start by itself. */
  const restedAt = Effect.fnUntraced(function* ({ thread, runs }: Records) {
    const ended = executedRuns(runs).flatMap(({ completedAt, userMessageId }) =>
      completedAt === null ? [] : [{ at: millis(completedAt), userMessageId }],
    );
    const { messages } = yield* projections.getThreadRecords(thread.id, ["messages"], {
      messageIds: ended.map(({ userMessageId }) => userMessageId),
    });
    const wakes = new Set(
      messages.flatMap(({ id, notification }) =>
        notification === undefined || notification.source.kind === "system" ? [] : [id],
      ),
    );
    const last = ended.find(({ userMessageId }) => !wakes.has(userMessageId)) ?? ended.at(-1);
    return last?.at ?? 0;
  });

  /** An idle thread that changes its account only after work in the background ended. */
  const planBackgroundWork = Effect.fnUntraced(function* (
    input: PlanInput,
    records: Records,
    work: {
      readonly id: string;
      /** When the owner requested the move or queued the message. */
      readonly requestedAt: number;
      readonly session: waitActions.EndingSession;
      readonly isBusy: boolean;
      readonly selection: ModelSelection;
      readonly summary: string;
    },
  ) {
    const { id, requestedAt, session, selection, summary } = work;
    const { thread } = records;
    const running = runningIn(session, work.isBusy);
    const since = Math.max(requestedAt, yield* restedAt(records));
    const ends = running.length === 0 ? since : yield* dueAt("backgroundCommand", since);
    const due = input.held(id) ? null : ends;
    return {
      waits: [
        {
          id,
          threadId: thread.id,
          reason: "backgroundCommand",
          since: iso(since),
          goesOnAt: isoOrNull(due),
          step: { type: "goOn", selection },
          ...heldMark(input.held(id)),
          ...(running.length === 0 ? {} : { running }),
          goOn: () => actions.endWork({ threadId: thread.id, selection, ends: session, summary }),
        },
      ],
      chores: [],
    } satisfies ThreadPlan;
  });

  /**
   * T3 Code holds the queue after a failure or a restart until somebody sends a message. Here the
   * stop is over, so the messages go on.
   */
  const planHeldQueue = Effect.fnUntraced(function* (
    input: PlanInput,
    records: Records,
    messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
    accounts: Accounts,
  ) {
    const { thread, runs } = records;
    const next = queuedRunsInDeliveryOrder({ runs, messages })[0];
    if (next === undefined) return NOTHING_TO_DO;
    const message = messages.find(({ id }) => id === next.userMessageId);
    const followsThread =
      message?.followsThreadSelection === true ||
      message?.delegatedCompletion !== undefined ||
      message?.notification?.source.kind === "monitor";
    const selection = followsThread ? thread.modelSelection : next.modelSelection;
    // T3 Code would hold the queue again at once while this account is switched off.
    if (accountOf(accounts, selection.instanceId) === undefined) return NOTHING_TO_DO;
    const session = endingSession(records, accounts, selection);
    if (session !== null && session.tasks.length > 0) {
      return yield* planBackgroundWork(input, records, {
        id: `background:${next.id}`,
        requestedAt: millis(next.requestedAt),
        session,
        isBusy: false,
        selection,
        summary: `Continued with ${nameOf(accounts, selection.instanceId)}.`,
      });
    }
    return {
      waits: [],
      chores: [{ id: `resume:${next.id}`, run: actions.resumeQueue(thread.id) }],
    } satisfies ThreadPlan;
  });

  /** The queued messages, and what brings those along that are still set to another account. */
  const readQueue = Effect.fnUntraced(function* (
    { thread, runs }: Records,
    accounts: Accounts,
    selectionOf: (run: OrchestrationV2Run) => ModelSelection,
  ) {
    const queued = runs.filter(({ status }) => status === "queued");
    if (queued.length === 0) return { queued, messages: [], moves: [] };
    const { messages } = yield* projections.getThreadRecords(thread.id, ["messages"], {
      messageIds: queued.map(({ userMessageId }) => userMessageId),
    });
    const moves = queued.flatMap((run): ReadonlyArray<Chore> => {
      const message = messages.find(({ id }) => id === run.userMessageId);
      const selection = selectionOf(run);
      if (
        message === undefined ||
        isFixed(message) ||
        accountOf(accounts, selection.instanceId) === undefined ||
        modelSelectionsEqual(selection, run.modelSelection)
      ) {
        return [];
      }
      return [
        {
          id: `move:${run.id}:${selection.instanceId}`,
          run: actions.moveQueued(run, message, selection),
        },
      ];
    });
    return { queued, messages, moves };
  });

  const planQueue = Effect.fnUntraced(function* (
    input: PlanInput,
    records: Records,
    endedRun: EndedRun | null,
  ) {
    const { thread, runs } = records;
    if (!runs.some(({ status }) => status === "queued")) return NOTHING_TO_DO;
    const accounts = yield* accountsOf(thread.projectId);
    const { queued, messages, moves } = yield* readQueue(records, accounts, (run) =>
      followThread(run, runs, accounts),
    );
    if (moves.length > 0) return { waits: [], chores: moves } satisfies ThreadPlan;
    // In a thread that left the archive after that, the queue is the owner's to resume.
    const isOver = endedRun !== null && millis(endedRun.completedAt) > input.backAt;
    return isOver && queued.some(({ queueHeld }) => queueHeld === true)
      ? yield* planHeldQueue(input, records, messages, accounts)
      : NOTHING_TO_DO;
  });

  /**
   * The owner moved the thread. Its turn and its work in the background end first, and a thread
   * that a failure stopped goes on where it went.
   */
  const planMove = Effect.fnUntraced(function* (
    input: PlanInput,
    records: Records,
    endedRun: EndedRun | null,
    rule: ForkThreadRule & { readonly move: ForkThreadMove },
  ) {
    const { thread, runs } = records;
    const { to, at } = rule.move;
    const present = thread.modelSelection;
    const accounts = yield* accountsOf(thread.projectId);
    const keepsModel = modelSelectionsEqual({ ...present, instanceId: to.instanceId }, to);
    const { moves } = yield* readQueue(records, accounts, ({ modelSelection }) =>
      keepsModel ? alongTo(modelSelection, to, accounts) : to,
    );
    if (moves.length > 0) return { waits: [], chores: moves } satisfies ThreadPlan;
    if (modelSelectionsEqual(present, to)) {
      return {
        waits: [],
        chores: [{ id: `moved:${thread.id}`, run: endMove(thread.id) }],
      } satisfies ThreadPlan;
    }
    if (endedRun?.status === "failed") {
      const goesOn = yield* planFailure(input, records, endedRun, rule);
      if (goesOn !== NOTHING_TO_DO) return goesOn;
    }
    const running = runs.some(isActiveRun);
    const latest = executedRuns(runs)[0];
    const isBusy = latest !== undefined && input.busy(latest.id);
    const session = running ? null : endingSession(records, accounts, to);
    if (session !== null && (session.tasks.length > 0 || isBusy)) {
      return yield* planBackgroundWork(input, records, {
        id: `background:${thread.id}:${at}`,
        requestedAt: Date.parse(at),
        session,
        isBusy,
        selection: to,
        summary: `Moved to ${nameOf(accounts, to.instanceId)}.`,
      });
    }
    // A running turn can change its model, but not its account.
    const waitsForTurn = running && present.instanceId !== to.instanceId;
    return {
      waits: [
        {
          id: `move:${thread.id}:${at}${running ? ":running" : ""}`,
          threadId: thread.id,
          ...(latest === undefined ? {} : { runId: latest.id }),
          reason: "move",
          since: at,
          goesOnAt: waitsForTurn ? null : at,
          step: { type: "goOn", selection: to },
          goOn: () => actions.select(thread.id, to),
        },
      ],
      chores: [],
    } satisfies ThreadPlan;
  });

  /** The parent of a delegated thread still waits for the result of a run that failed for good. */
  const planReport = Effect.fnUntraced(function* (
    { lineage, id }: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
  ) {
    if (lineage.relationshipToParent !== "subagent" || lineage.parentThreadId === null) return [];
    const tasks = yield* projections
      .getThreadRecords(lineage.parentThreadId, ["subagents"], { subagentChildThreadIds: [id] })
      .pipe(
        Effect.map(({ subagents }) => subagents),
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed([]) }),
      );
    const isOpen = tasks.some(
      ({ origin, childThreadId, result }) =>
        origin === "app_owned" && childThreadId === id && result === null,
    );
    return isOpen ? [{ id: `report:${run.id}`, run: actions.report(run) }] : [];
  });

  /** What the thread waits for, and what it does then. */
  return Effect.fn("waitPlans.plan")(function* (input: PlanInput) {
    const records = yield* projections
      .getThreadRecords(input.threadId, ["runs", "runtimeRequests", "providerThreads"], {
        latestRunLimit: RECENT_RUNS,
        runStatuses: ["queued"],
        runtimeRequestStatuses: ["pending"],
      })
      .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
    if (records === null) return NOTHING_TO_DO;
    const { thread, runs, runtimeRequests } = records;
    // A thread that moves to another machine starts nothing more here.
    const movesAway = thread.handoff !== undefined && thread.handoff.state !== "failed";
    if (thread.deletedAt !== null || isProviderNativeSubagentThread(thread) || movesAway) {
      return NOTHING_TO_DO;
    }
    const latest = executedRuns(runs)[0];
    const completedAt = latest?.completedAt ?? null;
    const isIdle = runtimeRequests.length === 0 && !runs.some(isActiveRun);
    const ended: EndedRun | null =
      isIdle && latest !== undefined && completedAt !== null ? { ...latest, completedAt } : null;
    const reportOf = (plan: ThreadPlan) =>
      ended?.status === "failed" && !goesOnSoon(plan, ended.id)
        ? planReport(thread, ended)
        : Effect.succeed([]);
    if (thread.archivedAt !== null) {
      return { waits: [], chores: yield* reportOf(NOTHING_TO_DO) } satisfies ThreadPlan;
    }
    const requests = yield* planRequests(thread, runtimeRequests, input);
    // T3 Code settles a quiet thread as of its last activity. A later time means that a person did.
    const isDone =
      ended !== null &&
      ((thread.settledOverride === "settled" &&
        (thread.settledAt === null || millis(thread.settledAt) > millis(ended.completedAt))) ||
        (yield* isForgotten(ended.completedAt)));

    const rule = (yield* rules.get)[thread.id];
    const step = Effect.fnUntraced(function* () {
      if (rule?.move !== undefined) {
        return yield* planMove(input, records, isDone ? null : ended, { ...rule, move: rule.move });
      }
      if (isDone) return NOTHING_TO_DO;
      const queue = yield* planQueue(input, records, ended?.status === "completed" ? ended : null);
      if (queue !== NOTHING_TO_DO || ended === null) return queue;
      if (ended.status === "failed") return yield* planFailure(input, records, ended, rule);
      return ended.status === "completed"
        ? yield* planApproval(input, thread, ended)
        : NOTHING_TO_DO;
    });
    const next: ThreadPlan = yield* step();
    return {
      waits: [...requests.waits, ...next.waits, ...(yield* planGuests(thread, input))],
      chores: [...requests.chores, ...next.chores, ...(yield* reportOf(next))],
    } satisfies ThreadPlan;
  });
});
