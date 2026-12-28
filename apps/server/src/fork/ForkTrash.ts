/**
 * Threads that a person deleted. For 30 days each of them is archived, stands in no list but this
 * one, and comes back as it was. After that T3 Code deletes it for good.
 */
import { IsoDateTime, ScheduledTaskId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { FORK_TRASH_DAYS, ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkDocument from "./ForkDocument.ts";
import { trashCommandId } from "./resting.ts";

/** Whoever deletes a thread waits so long for an agent to stop, and then it stops without them. */
const ANSWERS_AFTER = "10 seconds";
/** An agent that does not react to Stop is ended. */
const REACTS_WITHIN = "20 seconds";
/** Pauses before a thread that could not leave tries it again. */
const tryAgain = Schedule.exponential("2 seconds").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(10))),
  ),
);

const REFUSALS = {
  gone: "This thread was deleted for good.",
  works: "Something still runs in this thread.",
  failed: "The thread could not be read or changed.",
} as const;

export class ForkTrashError extends Schema.TaggedError<ForkTrashError>()("ForkTrashError", {
  reason: Schema.Literals(["gone", "works", "failed"]),
  /** So many of several threads. */
  count: Schema.optionalKey(Schema.Struct({ failed: Schema.Int, of: Schema.Int })),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    if (this.count === undefined) return REFUSALS[this.reason];
    const { failed, of } = this.count;
    const others = failed < of ? " The others are done." : "";
    return `${failed} of ${of} threads could not be changed.${others}`;
  }
}
const isTrashError = Schema.is(ForkTrashError);
const refused = Effect.mapError((cause: unknown) =>
  isTrashError(cause) ? cause : new ForkTrashError({ reason: "failed", cause }),
);

export class ForkTrash extends Context.Service<
  ForkTrash,
  {
    /** The deleted threads that can come back, then again after each change. */
    readonly changes: Stream.Stream<ReadonlyArray<ForkDeletedThread>>;
    readonly deletedIds: Effect.Effect<ReadonlySet<ThreadId>>;
    /** Takes a thread that a person deletes. False: this one cannot come back. */
    readonly keep: (threadId: ThreadId) => Effect.Effect<boolean, ForkTrashError>;
    readonly restore: (threadIds: ReadonlyArray<ThreadId>) => Effect.Effect<void, ForkTrashError>;
    readonly deleteNow: (threadIds: ReadonlyArray<ThreadId>) => Effect.Effect<void, ForkTrashError>;
  }
>()("t3/fork/ForkTrash") {}

const Entry = Schema.Struct({
  ...ForkDeletedThread.fields,
  /** What T3 Code runs in it at set times, which rests until it is back. */
  tasks: Schema.Array(ScheduledTaskId),
  /** When it went to the archive. Null: what runs in it has to end first. */
  archivedAt: Schema.NullOr(IsoDateTime),
});
type Entry = typeof Entry.Type;
const Entries = Schema.Array(Entry);
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Entries));
const encode = Schema.encodeEffect(Schema.fromJsonString(Entries));

const isAtWork = ({ activeRunId, runningSubagentCount = 0 }: OrchestrationV2ThreadShell) =>
  activeRunId !== null || runningSubagentCount > 0;

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const schedules = yield* ScheduledTasks.ScheduledTaskService;
  const document = yield* ForkDocument.open<ReadonlyArray<Entry>>({
    key: "trash",
    empty: [],
    decode,
    encode,
  });
  const leaving = yield* FiberMap.make<ThreadId>();
  /** Who deletes, restores or archives a thread is alone with it. */
  const turn = yield* KeyedLock.make<ThreadId>();

  const find = (threadId: ThreadId) =>
    Effect.map(document.get, (entries) => entries.find((entry) => entry.threadId === threadId));
  const note = (threadId: ThreadId, news: Partial<Entry>) =>
    document.modify((entries) =>
      entries.map((entry) => (entry.threadId === threadId ? { ...entry, ...news } : entry)),
    );
  const forget = (threadId: ThreadId) =>
    document.modify((entries) => entries.filter((entry) => entry.threadId !== threadId));

  const present = (threadId: ThreadId) =>
    Effect.map(threads.getThreadShell(threadId), (shell) =>
      shell === null || shell.deletedAt !== null ? null : shell,
    );
  const send = Effect.fnUntraced(function* (
    type: "thread.stop" | "thread.archive" | "thread.unarchive" | "thread.delete",
    threadId: ThreadId,
  ) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    yield* threads.dispatch({ type, threadId, commandId: trashCommandId(type, threadId, now) });
  });
  const setTasks = (tasks: Entry["tasks"], enabled: boolean) =>
    Effect.forEach(
      tasks,
      // The owner can have deleted one, and one with a set day can be too late.
      (id) => Effect.ignore(schedules.setEnabled({ id, enabled }), { log: true }),
      { discard: true },
    );

  /** The thread, its helpers and its side chats. */
  const familyOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const nested = yield* projections.listLiveNestedThreads(threadId);
    const family = new Set([threadId]);
    for (const parentId of family) {
      for (const child of nested) {
        if (child.parentThreadId === parentId) family.add(child.threadId);
      }
    }
    const shells = yield* threads.getShellSnapshot({ threadIds: [...family] });
    return [...shells.threads, ...shells.archivedThreads];
  });

  /** Those of the family in which something runs. */
  const workingIn = Effect.fnUntraced(function* (threadId: ThreadId) {
    const members = yield* familyOf(threadId);
    /** The stop of a thread reaches its helpers, but not its side chats. */
    const stopId = ({ id, lineage }: OrchestrationV2ThreadShell): ThreadId => {
      const parent = members.find((member) => member.id === lineage.parentThreadId);
      return id === threadId || lineage.sideChat || parent === undefined ? id : stopId(parent);
    };
    return members.filter(isAtWork).map((shell) => ({ id: shell.id, stopId: stopId(shell) }));
  });

  const endWork = Effect.fnUntraced(function* (threadId: ThreadId) {
    const working = yield* workingIn(threadId);
    if (working.length === 0) return;
    const hasEnded = workingIn(threadId).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: (left) => left.length === 0,
      }),
      Effect.timeoutOption(REACTS_WITHIN),
      Effect.map(Option.isSome),
    );
    // A stop is noted in the thread, and one that waits for its account would not go on after it.
    for (const id of new Set(working.map(({ stopId }) => stopId))) {
      yield* send("thread.stop", id);
    }
    if (yield* hasEnded) return;
    for (const { id } of yield* workingIn(threadId))
      yield* threads.forceStopThread({ threadId: id });
    if (!(yield* hasEnded)) return yield* new ForkTrashError({ reason: "works" });
  });

  const toArchive = (threadId: ThreadId) =>
    send("thread.archive", threadId).pipe(
      // A helper whose turn was taken back is in the way, and only a stop ends that.
      Effect.tapError(() => Effect.ignore(send("thread.stop", threadId), { log: true })),
    );
  const archive = Effect.fnUntraced(function* (threadId: ThreadId) {
    if ((yield* find(threadId)) === undefined) return;
    const thread = yield* present(threadId);
    if (thread === null) return yield* Effect.asVoid(forget(threadId));
    // T3 Code archives a thread also while its turn runs, and then the turn never ends.
    if ((yield* workingIn(threadId)).length > 0) {
      return yield* new ForkTrashError({ reason: "works" });
    }
    if (thread.archivedAt === null) yield* toArchive(threadId);
    // T3 Code leaves a side chat out whose helper is in the way, and does not say so.
    for (const { id, lineage, archivedAt } of yield* familyOf(threadId)) {
      const isSideChat = lineage.sideChat === true && lineage.parentThreadId === threadId;
      if (isSideChat && archivedAt === null) yield* toArchive(id);
    }
    const archivedAt = (yield* present(threadId))?.archivedAt;
    if (archivedAt) yield* note(threadId, { archivedAt: DateTime.formatIso(archivedAt) });
  });
  const leave = Effect.fn("ForkTrash.leave")(function* (threadId: ThreadId) {
    const entry = yield* find(threadId);
    if (entry === undefined || entry.archivedAt !== null) return;
    yield* setTasks(entry.tasks, false);
    yield* endWork(threadId);
    yield* turn.withLock(threadId, archive(threadId));
  });
  /** Also after a restart in between: whoever deleted the thread was told that it is gone. */
  const letLeave = (threadId: ThreadId) =>
    leave(threadId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("fork.thread-does-not-leave", { threadId, cause }),
      ),
      // oxlint-disable-next-line t3code/no-unbounded-retry -- it was deleted, so it has to leave
      Effect.retry(tryAgain),
      FiberMap.run(leaving, threadId, { onlyIfMissing: true }),
    );
  const hasLeft = (threadId: ThreadId) =>
    document.changes.pipe(
      Stream.filter((entries) =>
        entries.every((entry) => entry.threadId !== threadId || entry.archivedAt !== null),
      ),
      Stream.runHead,
    );

  const takeIn = Effect.fnUntraced(function* (threadId: ThreadId) {
    if ((yield* find(threadId)) !== undefined) return true;
    const thread = yield* present(threadId);
    // Side chats and helpers exist only inside their thread.
    if (thread === null || !isListedThreadLineage(thread.lineage)) return false;
    const { tasks } = yield* schedules.list();
    const now = yield* DateTime.now;
    const entry: Entry = {
      threadId,
      title: thread.title,
      projectId: thread.projectId,
      deletedAt: DateTime.formatIso(now),
      endsAt: DateTime.formatIso(DateTime.add(now, { days: FORK_TRASH_DAYS })),
      wasArchived: thread.archivedAt !== null,
      tasks: tasks.flatMap((task) => (task.threadId === threadId && task.enabled ? [task.id] : [])),
      archivedAt: null,
    };
    yield* document.modify((entries) => [...entries, entry]);
    return true;
  });
  const keep = Effect.fn("ForkTrash.keep")(function* (threadId: ThreadId) {
    if (!(yield* turn.withLock(threadId, takeIn(threadId)))) return false;
    yield* letLeave(threadId);
    yield* Effect.timeoutOption(hasLeft(threadId), ANSWERS_AFTER);
    return true;
  }, refused);

  /** The thread is in the lists again. The entry goes last, so a restart in between ends it too. */
  const putBack = Effect.fnUntraced(function* ({ threadId, tasks }: Entry) {
    yield* setTasks(tasks, true);
    yield* forget(threadId);
  });

  const bringBack = Effect.fnUntraced(function* (threadId: ThreadId) {
    yield* FiberMap.remove(leaving, threadId);
    const entry = yield* find(threadId);
    const thread = yield* present(threadId);
    if (thread === null) return yield* new ForkTrashError({ reason: "gone" });
    // Without an entry, another device brought it back first.
    if (entry === undefined) return;
    if (thread.archivedAt !== null && !entry.wasArchived) yield* send("thread.unarchive", threadId);
    yield* putBack(entry);
  }, refused);

  const end = Effect.fnUntraced(function* (threadId: ThreadId) {
    if ((yield* find(threadId)) === undefined) return;
    if ((yield* present(threadId)) !== null) yield* send("thread.delete", threadId);
    yield* FiberMap.remove(leaving, threadId);
    yield* forget(threadId);
  }, refused);

  /** Does it to each thread, whatever becomes of the others, and also if the caller hangs up. */
  const toEach = Effect.fnUntraced(function* (
    threadIds: ReadonlyArray<ThreadId>,
    work: (threadId: ThreadId) => Effect.Effect<void, ForkTrashError>,
  ) {
    const [, failures] = yield* Effect.uninterruptible(
      Effect.partition(threadIds, (threadId) => turn.withLock(threadId, work(threadId))),
    );
    const [first] = failures;
    if (first === undefined) return;
    yield* Effect.logWarning("fork.threads-not-changed", { failures });
    if (threadIds.length === 1) return yield* first;
    return yield* new ForkTrashError({
      reason: first.reason,
      count: { failed: failures.length, of: threadIds.length },
      cause: first,
    });
  });

  /** Others can change the thread too: an agent, its project, or an older version of this server. */
  const settle = Effect.fnUntraced(function* (threadId: ThreadId) {
    const entry = yield* find(threadId);
    if (entry === undefined) return;
    const thread = yield* present(threadId);
    if (thread === null) return yield* end(threadId);
    if (entry.archivedAt === null) return yield* Effect.asVoid(letLeave(threadId));
    const archivedAt = thread.archivedAt && DateTime.formatIso(thread.archivedAt);
    if (archivedAt !== entry.archivedAt) return yield* putBack(entry);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (Date.parse(entry.endsAt) <= now) yield* end(threadId);
  }, refused);

  const changed = orchestrator.streamReactorEvents("lifecycle").pipe(
    Stream.filter(({ type }) => type === "thread.deleted" || type === "thread.unarchived"),
    Stream.map(({ threadId }) => [threadId]),
  );
  const all = Stream.mapEffect(Stream.tick("6 hours"), () =>
    Effect.map(document.get, (entries) => entries.map(({ threadId }) => threadId)),
  );
  yield* forkParked(
    Stream.runForEach(Stream.merge(all, changed), (threadIds) =>
      Effect.ignore(toEach(threadIds, settle)),
    ).pipe(
      Effect.catchCause((cause) => Effect.logWarning("fork.events-lost", { cause })),
      Effect.andThen(Effect.sleep("5 seconds")),
      Effect.forever,
    ),
  );

  return ForkTrash.of({
    changes: document.changes.pipe(
      Stream.map((entries) =>
        entries.map(
          Struct.pick(["threadId", "title", "projectId", "deletedAt", "endsAt", "wasArchived"]),
        ),
      ),
      Stream.changes,
    ),
    deletedIds: Effect.map(document.get, (entries) => new Set(entries.map((e) => e.threadId))),
    keep,
    restore: Effect.fn("ForkTrash.restore")((threadIds) => toEach(threadIds, bringBack)),
    deleteNow: Effect.fn("ForkTrash.deleteNow")((threadIds) => toEach(threadIds, end)),
  });
});

export const layer = Layer.effect(ForkTrash, make);
