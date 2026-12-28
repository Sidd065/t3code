/**
 * Lets stopped threads go on by themselves. It looks at a thread after each event that can stop it,
 * waits as long as the settings say, and then does what `waitPlans` planned. Everything it knows can
 * be read again from the stored threads, so a restart loses nothing.
 */
import { IsoDateTime, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkThreadMove,
  ForkThreadsMoveInput,
  ForkThreadsMoveResult,
} from "@t3tools/contracts/fork/accounts";
import type { ForkWait, ForkWaitActInput } from "@t3tools/contracts/fork/waits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { offersModel } from "@t3tools/shared/fork/accounts";
import { Quiescence } from "@t3tools/shared/Quiescence";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  dispatchErrorCode,
  userFacingDispatchErrorMessage,
} from "../orchestration-v2/UserFacingErrors.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkAccounts from "./ForkAccounts.ts";
import * as ForkDocument from "./ForkDocument.ts";
import * as ForkFollowUp from "./ForkFollowUp.ts";
import * as ForkSettings from "./ForkSettings.ts";
import * as ForkThreadRules from "./ForkThreadRules.ts";
import * as waitPlans from "./waitPlans.ts";

const MINUTE_MS = 60_000;
/** One command writes several events in a row. This pause makes one look out of them. */
const SETTLE_MS = 100;
/** A laptop that slept, or a changed clock, moves a due time, so the engine never sleeps longer. */
const LONGEST_SLEEP_MS = 30_000;
/** Pauses after a try that did not get the thread going. */
const TRY_AGAIN_MS = [5_000, 15_000, MINUTE_MS, 5 * MINUTE_MS] as const;
/** How long the threads leave an account at once when nobody knows its reset. */
const FOLLOW_MS = 5 * 60 * MINUTE_MS;
/** How long a session that refused to end counts as busy, before it is asked again. */
const BUSY_MS = 5 * MINUTE_MS;
/** A held wait outlives its thread's stop by far less. */
const HELD_MS = 60 * 24 * 60 * MINUTE_MS;

export class ForkWaitError extends Schema.TaggedError<ForkWaitError>()("ForkWaitError", {
  waitId: Schema.String,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class ForkMoveError extends Schema.TaggedError<ForkMoveError>()("ForkMoveError", {
  instanceId: ProviderInstanceId,
}) {
  override get message(): string {
    return "This machine does not have that account.";
  }
}

export class ForkWaits extends Context.Service<
  ForkWaits,
  {
    /** The present waits of all threads, as soon as they are known, then again after each change. */
    readonly changes: Stream.Stream<ReadonlyArray<ForkWait>>;
    readonly act: (
      input: ForkWaitActInput,
    ) => Effect.Effect<void, ForkWaitError | ForkDocument.ForkDocumentWriteError>;
    /** Sends threads to another account or model, each as soon as nothing runs in it. */
    readonly move: (
      input: ForkThreadsMoveInput,
    ) => Effect.Effect<
      ForkThreadsMoveResult,
      ForkMoveError | ForkDocument.ForkDocumentWriteError | ProjectionStore.ProjectionStoreV2Error
    >;
  }
>()("t3/fork/ForkWaits") {}

/** The waits that the owner stopped, and the threads that left the archive. Each with its time. */
const Held = Schema.Record(Schema.String, IsoDateTime);
type Held = typeof Held.Type;
const decodeHeld = Schema.decodeUnknownEffect(Schema.fromJsonString(Held));
const encodeHeld = Schema.encodeEffect(Schema.fromJsonString(Held));
const backId = (threadId: ThreadId) => `back:${threadId}`;

interface Tried {
  readonly count: number;
  /** The next try comes no earlier. */
  readonly until: number;
  readonly refusal: string | undefined;
}

/** A thread that waits for something or has something to do. */
interface Watched {
  readonly plan: waitPlans.ThreadPlan;
  readonly tried: ReadonlyMap<string, Tried>;
}

/** When the step is due, or null while it waits for the owner. */
function dueAt(goesOnAt: string | null, tried: Tried | undefined): number | null {
  return goesOnAt === null ? null : Math.max(Date.parse(goesOnAt), tried?.until ?? 0);
}

/** When the thread needs the engine next. */
const nextDue = ({ plan: { chores, waits }, tried }: Watched): number =>
  Math.min(
    ...chores.map(({ id }) => tried.get(id)?.until ?? 0),
    ...waits.map(({ id, goesOnAt }) => dueAt(goesOnAt, tried.get(id)) ?? Infinity),
  );

function shownWait(
  { goOn: _goOn, runId: _runId, othersFollow: _othersFollow, ...wait }: waitPlans.PlannedWait,
  tried?: Tried,
) {
  const due = dueAt(wait.goesOnAt, tried);
  return {
    ...wait,
    goesOnAt: due === null ? null : DateTime.formatIso(DateTime.makeUnsafe(due)),
    ...(tried?.refusal === undefined ? {} : { refusal: tried.refusal }),
  } satisfies ForkWait;
}

const canStopThread = ({ type }: OrchestrationV2DomainEvent) =>
  type.startsWith("thread.") ||
  type === "run.created" ||
  type === "run.updated" ||
  type === "runtime-request.updated" ||
  type === "plan.updated";

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ForkSettings.ForkSettings;
  const accounts = yield* ForkAccounts.ForkAccounts;
  const rules = yield* ForkThreadRules.ForkThreadRules;
  const followUp = yield* ForkFollowUp.ForkFollowUp;
  const quiescence = yield* Quiescence;
  const plan = yield* waitPlans.make;
  const held = yield* ForkDocument.open<Held>({
    key: "waits",
    empty: {},
    decode: decodeHeld,
    encode: encodeHeld,
  });

  const watched = new Map<ThreadId, Watched>();
  /** Threads to look at in the next round. */
  const touched = new Set<ThreadId>();
  /** Runs whose session refused to end, though the thread names nothing that runs in it. */
  const busyUntil = new Map<RunId, number>();
  const answeringAt = new Map<string, number>();
  const shown = yield* SubscriptionRef.make<ReadonlyArray<ForkWait>>([]);
  /** After a start, no list is right before every thread had its look. */
  const known = yield* Deferred.make<void>();
  let touchedAll = false;
  const wake = yield* Queue.sliding<void>(1);
  /** The engine and the owner take turns, one step at a time. */
  const turn = yield* Semaphore.make(1);

  const nowMillis = Effect.map(DateTime.now, DateTime.toEpochMillis);
  const touch = (threadIds: Iterable<ThreadId>) =>
    Effect.suspend(() => {
      for (const threadId of threadIds) touched.add(threadId);
      return Queue.offer(wake, undefined);
    });

  const planFor = Effect.fnUntraced(function* (threadId: ThreadId) {
    const stopped = yield* held.get;
    const now = yield* nowMillis;
    return yield* plan({
      threadId,
      held: (waitId) => waitId in stopped,
      busy: (runId) => (busyUntil.get(runId) ?? 0) > now,
      answeringAt: (waitId) => answeringAt.get(waitId) ?? 0,
      backAt: Date.parse(stopped[backId(threadId)] ?? "") || 0,
    });
  });

  const goesOn = Effect.fn("ForkWaits.goesOn")(
    function* (run: OrchestrationV2Run) {
      return run.status === "failed" && waitPlans.goesOnSoon(yield* planFor(run.threadId), run.id);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("fork.follow-up-unknown", { cause }).pipe(Effect.as(false)),
    ),
  );

  const look = Effect.fn("ForkWaits.look")(function* (threadId: ThreadId) {
    const next = yield* planFor(threadId);
    const ids = new Set([...next.waits, ...next.chores].map(({ id }) => id));
    const tried = [...(watched.get(threadId)?.tried ?? [])].filter(([id]) => ids.has(id));
    if (ids.size === 0) watched.delete(threadId);
    else watched.set(threadId, { plan: next, tried: new Map(tried) });
    return next;
  });

  const show = Effect.suspend(() => {
    const waits = [...watched.values()].flatMap(({ plan: { waits: planned }, tried }) =>
      planned.map((wait) => shownWait(wait, tried.get(wait.id))),
    );
    return SubscriptionRef.updateSome(shown, (before) =>
      JSON.stringify(before) === JSON.stringify(waits) ? Option.none() : Option.some(waits),
    );
  });

  /** Takes a step and remembers it, because a step that changes nothing must not run in a loop. */
  const take = Effect.fnUntraced(function* (
    threadId: ThreadId,
    id: string,
    step: Effect.Effect<void, waitPlans.PlanError>,
  ) {
    const refusal = yield* step.pipe(
      Effect.timeout("1 minute"),
      Effect.as(undefined),
      Effect.catch((cause) =>
        Effect.logWarning("fork.wait-refused", { threadId, id, cause }).pipe(
          Effect.as(
            userFacingDispatchErrorMessage(cause) ?? "It did not work. The server's log says why.",
          ),
        ),
      ),
    );
    const now = yield* nowMillis;
    const thread = watched.get(threadId);
    if (thread !== undefined) {
      const count = (thread.tried.get(id)?.count ?? 0) + 1;
      const pause = TRY_AGAIN_MS[Math.min(count, TRY_AGAIN_MS.length) - 1] ?? TRY_AGAIN_MS[0];
      const tried = new Map(thread.tried).set(id, { count, until: now + pause, refusal });
      watched.set(threadId, { ...thread, tried });
    }
    return refusal;
  });

  const goOn = Effect.fnUntraced(function* (
    wait: waitPlans.PlannedWait,
    selection: ModelSelection | undefined,
    by: "owner" | "server",
  ) {
    const refusal = yield* take(wait.threadId, wait.id, wait.goOn(selection, by));
    const isBusy = dispatchErrorCode(refusal) !== undefined;
    if (isBusy && wait.runId !== undefined) {
      busyUntil.set(wait.runId, (yield* nowMillis) + BUSY_MS);
    }
    return { refusal, isBusy };
  });

  /** Lets the other threads on the account leave it without a wait of their own. */
  const follow = Effect.fnUntraced(function* ({ instanceId, instanceFreeAt }: ForkWait) {
    if (instanceId === undefined) return;
    const freeAt = Date.parse(instanceFreeAt ?? "");
    const until = Number.isFinite(freeAt) ? freeAt : (yield* nowMillis) + FOLLOW_MS;
    yield* accounts.follow(instanceId, until);
  });

  /** Does what is due in the thread, after a fresh look at it. */
  const takeDue = Effect.fn("ForkWaits.takeDue")(function* (threadId: ThreadId) {
    const { chores, waits } = yield* look(threadId);
    const now = yield* nowMillis;
    const tried = (id: string) => watched.get(threadId)?.tried.get(id);
    const dueChores = chores.filter(({ id }) => (tried(id)?.until ?? 0) <= now);
    for (const { id, run } of dueChores) {
      if ((yield* take(threadId, id, run)) !== undefined) return;
    }
    // A chore can change what the thread waits for.
    if (dueChores.length > 0) return;
    for (const wait of waits) {
      const due = dueAt(wait.goesOnAt, tried(wait.id));
      if (due === null || due > now) continue;
      const { refusal } = yield* goOn(wait, undefined, "server");
      const leaves =
        wait.step?.type === "goOn" && wait.step.selection.instanceId !== wait.instanceId;
      if (refusal === undefined && leaves && wait.othersFollow === true) yield* follow(wait);
    }
  });

  /** A failure, such as a busy database, leaves the thread for a later look. */
  const guarded = (threadId: ThreadId, step: Effect.Effect<unknown, waitPlans.PlanError>) =>
    step.pipe(
      turn.withPermits(1),
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.wait-failed", { threadId, cause }).pipe(
          Effect.andThen(Effect.sync(() => watched.delete(threadId))),
          Effect.andThen(
            Effect.sleep(LONGEST_SLEEP_MS).pipe(
              Effect.andThen(touch([threadId])),
              Effect.forkScoped,
            ),
          ),
        ),
      ),
      Effect.asVoid,
    );

  const round = Effect.gen(function* () {
    const threadIds = [...touched];
    const isEveryThread = touchedAll;
    touched.clear();
    for (const threadId of threadIds) yield* guarded(threadId, look(threadId));
    yield* show;
    if (isEveryThread) yield* Deferred.succeed(known, undefined);
    const now = yield* nowMillis;
    const due = [...watched].flatMap(([id, thread]) => (nextDue(thread) <= now ? [id] : []));
    if (due.length === 0) return;
    for (const threadId of due) yield* guarded(threadId, takeDue(threadId));
    yield* touch(due);
  });

  const run = Effect.gen(function* () {
    const now = yield* nowMillis;
    const next = Math.min(...[...watched.values()].map(nextDue));
    const pause = Math.min(Math.max(next - now, 0), LONGEST_SLEEP_MS);
    const event = yield* quiescence.waiting(Effect.timeoutOption(Queue.take(wake), pause));
    if (Option.isSome(event)) yield* quiescence.waiting(Effect.sleep(SETTLE_MS));
    yield* round;
  }).pipe(Effect.forever, quiescence.busy);

  const lookAtAll = Effect.gen(function* () {
    const threads = yield* projections.listActiveShellIndex();
    yield* Effect.suspend(() => {
      touchedAll = true;
      for (const { id } of threads) touched.add(id);
      return Queue.offer(wake, undefined);
    });
  }).pipe(Effect.catchCause((cause) => Effect.logWarning("fork.threads-not-read", { cause })));

  const heed = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const { threadId } = event;
    if (event.type === "thread.deleted")
      yield* Effect.ignore(rules.forget(threadId), { log: true });
    if (event.type === "thread.unarchived") {
      const at = DateTime.formatIso(event.occurredAt);
      yield* Effect.ignore(
        held.modify((before) => ({ ...before, [backId(threadId)]: at })),
        { log: true },
      );
    }
    if (event.type === "run.updated" && event.payload.status === "completed") {
      const { modelSelection, requestedAt, startedAt, completedAt } = event.payload;
      yield* accounts.worked({
        selection: modelSelection,
        startedAt: DateTime.toEpochMillis(startedAt ?? requestedAt),
        at: DateTime.toEpochMillis(completedAt ?? event.occurredAt),
      });
    }
    // The end of background work matters only to a thread that waits for it.
    const endsWork = event.type === "provider-thread.updated" && watched.has(threadId);
    if (endsWork || canStopThread(event)) yield* touch([threadId]);
  });

  const forgotten = (yield* nowMillis) - HELD_MS;
  yield* held.modify((before) => {
    const kept = Object.entries(before).filter(([, at]) => Date.parse(at) > forgotten);
    return kept.length === Object.keys(before).length ? before : Object.fromEntries(kept);
  });
  yield* Ref.set(followUp.answer, goesOn);
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), heed).pipe(
      Effect.catchCause((cause) => Effect.logWarning("fork.events-lost", { cause })),
      Effect.andThen(Effect.sleep("5 seconds")),
      Effect.andThen(lookAtAll),
      Effect.forever,
    ),
  );
  // A thread that waits without an end is not watched, and a new setting can give it one.
  yield* forkParked(Stream.runForEach(settings.changes, () => lookAtAll));
  const touchWatched = () => Effect.suspend(() => touch(watched.keys()));
  yield* forkParked(Stream.runForEach(accounts.changes, touchWatched));
  yield* forkParked(Stream.runForEach(rules.changes, touchWatched));
  yield* forkParked(Stream.runForEach(registry.streamChanges, touchWatched));
  yield* forkParked(lookAtAll.pipe(Effect.repeat(Schedule.spaced("10 minutes"))));
  yield* forkParked(run);

  const act = Effect.fn("ForkWaits.act")(function* ({ waitId, action }: ForkWaitActInput) {
    const over = new ForkWaitError({
      waitId,
      message: "The thread does not wait for this any more.",
    });
    const threadId = [...watched].find(([, thread]) =>
      thread.plan.waits.some(({ id }) => id === waitId),
    )?.[0];
    if (threadId === undefined) return yield* over;
    const lookNow = look(threadId).pipe(
      Effect.mapError(
        (cause) => new ForkWaitError({ waitId, message: "The thread could not be read.", cause }),
      ),
    );
    if (action.type !== "goOnNow") {
      const now = yield* DateTime.now;
      if (action.type === "answering") answeringAt.set(waitId, DateTime.toEpochMillis(now));
      else {
        yield* held.modify(({ [waitId]: _before, ...others }) =>
          action.type === "hold" ? { ...others, [waitId]: DateTime.formatIso(now) } : others,
        );
      }
      yield* turn.withPermits(1)(lookNow);
      yield* show;
      return yield* touch([threadId]);
    }
    yield* Effect.gen(function* () {
      const wait = (yield* lookNow).waits.find(({ id }) => id === waitId);
      if (wait === undefined) return yield* over;
      if (action.everyThread === true) yield* follow(wait);
      const selection = action.selection ?? wait.takeOver;
      const first = yield* goOn(wait, selection, "owner");
      // The owner said now, so work in the background gets no wait of its own.
      const { refusal } = first.isBusy ? yield* goOn(wait, selection, "owner") : first;
      if (refusal !== undefined) return yield* new ForkWaitError({ waitId, message: refusal });
    }).pipe(turn.withPermits(1), Effect.ensuring(touch([threadId])));
  });

  const threadsOn = Effect.fnUntraced(function* (instanceId: ProviderInstanceId) {
    const ids: Array<ThreadId> = [];
    for (const { id } of yield* projections.listActiveShellIndex()) {
      const thread = yield* projections.findThread(id);
      if (thread?.modelSelection.instanceId !== instanceId) continue;
      if (!isProviderNativeSubagentThread(thread)) ids.push(id);
    }
    return ids;
  });

  const move = Effect.fn("ForkWaits.move")(function* ({
    threadIds: named,
    from,
    to,
  }: ForkThreadsMoveInput) {
    const at = DateTime.formatIso(yield* DateTime.now);
    const threadIds = new Set([...named, ...(from === undefined ? [] : yield* threadsOn(from))]);
    const moves = new Map<ThreadId, ForkThreadMove | null>();
    const withoutModel: Array<ThreadId> = [];
    if (to === null) {
      for (const threadId of threadIds) moves.set(threadId, null);
    } else {
      const { instanceId } = to;
      const account = (yield* registry.getProviders).find(
        (candidate) => candidate.instanceId === instanceId && candidate.enabled,
      );
      if (account === undefined) return yield* new ForkMoveError({ instanceId });
      for (const threadId of threadIds) {
        const thread = yield* projections.findThread(threadId);
        if (thread === null) continue;
        const { model, options } = to.model === undefined ? thread.modelSelection : to;
        if (model === undefined || !offersModel(account, model)) withoutModel.push(threadId);
        else {
          const selection = { instanceId, model, ...(options === undefined ? {} : { options }) };
          moves.set(threadId, { to: selection, at });
        }
      }
    }
    yield* rules.move(moves);
    yield* touch(moves.keys());
    return { withoutModel } satisfies ForkThreadsMoveResult;
  });

  const changes = Stream.unwrap(Effect.as(Deferred.await(known), SubscriptionRef.changes(shown)));
  return ForkWaits.of({ changes, act, move });
});

export const layer = Layer.effect(ForkWaits, make);
