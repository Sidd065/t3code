/**
 * Threads that a person deleted. For 30 days each of them is archived, stands in no list but this
 * one, and comes back as it was. After that T3 Code deletes it for good.
 */
import {
  CommandId,
  IsoDateTime,
  ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { FORK_TRASH_DAYS, ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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
import { queuedRunsInDeliveryOrder } from "../orchestration-v2/QueuedRunOrder.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkDocument from "./ForkDocument.ts";
import * as ForkTexts from "./ForkTexts.ts";

/** Whoever deletes a thread waits so long for an agent to stop, and then it stops without them. */
const ANSWERS_AFTER = "10 seconds";
/** An agent that does not react to Stop is ended. */
const REACTS_WITHIN = "20 seconds";

const REFUSALS = {
  gone: "This thread was deleted for good.",
  failed: "The thread could not be read or changed.",
} as const;

export class ForkTrashError extends Schema.TaggedError<ForkTrashError>()("ForkTrashError", {
  reason: Schema.Literals(["gone", "failed"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return REFUSALS[this.reason];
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
  /** The app drops the unsent message together with the thread. */
  unsent: Schema.String,
  /** What the owner sent and the agent did not get, because the archive empties the queue. */
  queued: Schema.String,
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
  const texts = yield* ForkTexts.ForkTexts;
  const document = yield* ForkDocument.open<ReadonlyArray<Entry>>({
    key: "trash",
    empty: [],
    decode,
    encode,
  });
  const leaving = yield* FiberMap.make<ThreadId>();

  const find = (threadId: ThreadId) =>
    Effect.map(document.get, (entries) => entries.find((entry) => entry.threadId === threadId));
  const note = (threadId: ThreadId, news: Partial<Entry>) =>
    document.modify((entries) =>
      entries.map((entry) => (entry.threadId === threadId ? { ...entry, ...news } : entry)),
    );
  /** Whoever gets the entry is the only one who does. */
  const take = Effect.fnUntraced(function* (threadId: ThreadId) {
    let taken: Entry | undefined;
    yield* document.modify((entries) => {
      taken = entries.find((entry) => entry.threadId === threadId);
      return taken === undefined ? entries : entries.filter((entry) => entry !== taken);
    });
    return taken;
  });

  const present = (threadId: ThreadId) =>
    Effect.map(threads.getThreadShell(threadId), (shell) =>
      shell === null || shell.deletedAt !== null ? null : shell,
    );
  /** A refused command id stays refused, so every try has its own. */
  const send = Effect.fnUntraced(function* (
    type: "thread.stop" | "thread.archive" | "thread.unarchive" | "thread.delete",
    threadId: ThreadId,
  ) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const commandId = CommandId.make(`command:fork-trash:${type}:${threadId}:${now}`);
    yield* threads.dispatch({ type, threadId, commandId });
  });
  const setTasks = (tasks: Entry["tasks"], enabled: boolean) =>
    Effect.forEach(
      tasks,
      // The owner can have deleted one, and one with a set day can be too late.
      (id) => Effect.ignore(schedules.setEnabled({ id, enabled }), { log: true }),
      { discard: true },
    );

  /** The thread, its helpers and its side chats, as far as something runs in them. */
  const workingIn = Effect.fnUntraced(function* (threadId: ThreadId) {
    const nested = yield* projections.listLiveNestedThreads(threadId);
    const family = new Set([threadId]);
    for (const parentId of family) {
      for (const child of nested) {
        if (child.parentThreadId === parentId) family.add(child.threadId);
      }
    }
    const shells = yield* threads.getShellSnapshot({ threadIds: [...family] });
    return [...shells.threads, ...shells.archivedThreads].filter(isAtWork);
  });

  /** T3 Code archives a thread also while its turn runs, and then the turn never ends. */
  const endWork = Effect.fnUntraced(function* (threadId: ThreadId) {
    const working = yield* workingIn(threadId);
    // A stop is noted in the thread, so one that rests goes without it.
    if (working.length === 0) return;
    const hasEnded = workingIn(threadId).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: (left) => left.length === 0,
      }),
      Effect.timeoutOption(REACTS_WITHIN),
      Effect.map(Option.isSome),
    );
    // The stop of a thread reaches its helpers, but not its side chats.
    const sideChats = working.filter(({ id, lineage }) => id !== threadId && lineage.sideChat);
    for (const id of [threadId, ...sideChats.map((shell) => shell.id)]) {
      yield* send("thread.stop", id);
    }
    if (yield* hasEnded) return;
    for (const { id } of yield* workingIn(threadId))
      yield* threads.forceStopThread({ threadId: id });
    if (!(yield* hasEnded)) yield* Effect.logWarning("fork.turn-does-not-end", { threadId });
  });

  const queuedWords = Effect.fnUntraced(function* (threadId: ThreadId) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued"],
    });
    if (runs.length === 0) return "";
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageIds: runs.map(({ userMessageId }) => userMessageId),
    });
    return queuedRunsInDeliveryOrder({ runs, messages })
      .flatMap(({ userMessageId }) =>
        messages.flatMap(({ id, createdBy, scheduledTaskId, context, text }) => {
          const isOwners = createdBy === "user" && scheduledTaskId === undefined && !context?.guest;
          return id === userMessageId && isOwners ? [text] : [];
        }),
      )
      .join("\n\n");
  });

  const leave = Effect.fn("ForkTrash.leave")(function* (threadId: ThreadId) {
    const entry = yield* find(threadId);
    if (entry === undefined) return;
    yield* setTasks(entry.tasks, false);
    yield* endWork(threadId);
    const queued = yield* queuedWords(threadId);
    if (queued !== "") yield* note(threadId, { queued });
    if ((yield* present(threadId))?.archivedAt === null) yield* send("thread.archive", threadId);
    const archivedAt = (yield* present(threadId))?.archivedAt;
    if (archivedAt) yield* note(threadId, { archivedAt: DateTime.formatIso(archivedAt) });
  });
  /** Also after a restart in between: whoever deleted the thread was told that it is gone. */
  const letLeave = (threadId: ThreadId) =>
    leave(threadId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("fork.thread-does-not-leave", { threadId, cause }).pipe(
          Effect.andThen(Effect.sleep("30 seconds")),
        ),
      ),
      Effect.repeat({
        while: () => Effect.map(find(threadId), (entry) => entry?.archivedAt === null),
      }),
      FiberMap.run(leaving, threadId, { onlyIfMissing: true }),
    );
  const hasLeft = (threadId: ThreadId) =>
    document.changes.pipe(
      Stream.filter((entries) =>
        entries.every((entry) => entry.threadId !== threadId || entry.archivedAt !== null),
      ),
      Stream.runHead,
    );

  const keep = Effect.fn("ForkTrash.keep")(function* (threadId: ThreadId) {
    if ((yield* find(threadId)) === undefined) {
      const thread = yield* present(threadId);
      // Side chats and helpers exist only inside their thread.
      if (thread === null || !isListedThreadLineage(thread.lineage)) return false;
      const { tasks } = yield* schedules.list();
      const unsent = yield* texts.read(threadId, "unsent");
      const now = yield* DateTime.now;
      const entry: Entry = {
        threadId,
        title: thread.title,
        projectId: thread.projectId,
        deletedAt: DateTime.formatIso(now),
        endsAt: DateTime.formatIso(DateTime.add(now, { days: FORK_TRASH_DAYS })),
        wasArchived: thread.archivedAt !== null,
        tasks: tasks.flatMap((task) =>
          task.threadId === threadId && task.enabled ? [task.id] : [],
        ),
        unsent: unsent.text,
        queued: "",
        archivedAt: null,
      };
      yield* document.modify((entries) =>
        entries.some((other) => other.threadId === threadId) ? entries : [...entries, entry],
      );
    }
    yield* letLeave(threadId);
    yield* Effect.timeoutOption(hasLeft(threadId), ANSWERS_AFTER);
    return true;
  }, refused);

  /** The thread is in the lists again, and gets what it lost on its way out. */
  const putBack = Effect.fnUntraced(function* (threadId: ThreadId) {
    const entry = yield* take(threadId);
    if (entry === undefined) return;
    yield* setTasks(entry.tasks, true);
    const { text, at } = yield* texts.read(threadId, "unsent");
    // Where the thread was still open, someone can have written on.
    const unsent = text.includes(entry.unsent) ? "" : entry.unsent;
    const words = [entry.queued, unsent, text].filter((part) => part !== "").join("\n\n");
    yield* texts.write({ threadId, kind: "unsent", text: words, over: at });
  });

  const restore = Effect.fn("ForkTrash.restore")(function* (threadIds: ReadonlyArray<ThreadId>) {
    let isGone = false;
    for (const threadId of threadIds) {
      yield* FiberMap.remove(leaving, threadId);
      const entry = yield* find(threadId);
      const thread = yield* present(threadId);
      if (thread === null) isGone = true;
      // Without an entry, another device brought it back first.
      if (thread === null || entry === undefined) continue;
      if (thread.archivedAt !== null && !entry.wasArchived)
        yield* send("thread.unarchive", threadId);
      yield* putBack(threadId);
    }
    if (isGone) return yield* new ForkTrashError({ reason: "gone" });
  }, refused);

  const deleteNow = Effect.fn("ForkTrash.deleteNow")(function* (
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    for (const threadId of threadIds) {
      if ((yield* find(threadId)) === undefined) continue;
      yield* FiberMap.remove(leaving, threadId);
      if ((yield* present(threadId)) !== null) yield* send("thread.delete", threadId);
      yield* take(threadId);
    }
  }, refused);

  /** Others can change the thread too: an agent, its project, or an older version of this server. */
  const settle = Effect.fnUntraced(function* (threadId: ThreadId) {
    const entry = yield* find(threadId);
    if (entry === undefined) return;
    const thread = yield* present(threadId);
    if (thread === null) return yield* Effect.asVoid(take(threadId));
    if (entry.archivedAt === null) return yield* Effect.asVoid(letLeave(threadId));
    const archivedAt = thread.archivedAt && DateTime.formatIso(thread.archivedAt);
    if (archivedAt !== entry.archivedAt) return yield* putBack(threadId);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (Date.parse(entry.endsAt) <= now) yield* deleteNow([threadId]);
  });

  const changed = orchestrator.streamReactorEvents("lifecycle").pipe(
    Stream.filter(({ type }) => type === "thread.deleted" || type === "thread.unarchived"),
    Stream.map(({ threadId }) => [threadId]),
  );
  const all = Stream.mapEffect(Stream.tick("6 hours"), () =>
    Effect.map(document.get, (entries) => entries.map(({ threadId }) => threadId)),
  );
  yield* forkParked(
    Stream.runForEach(Stream.merge(all, changed), (threadIds) =>
      Effect.forEach(threadIds, (threadId) => Effect.ignore(settle(threadId), { log: true }), {
        discard: true,
      }),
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
    restore,
    deleteNow,
  });
});

export const layer = Layer.effect(ForkTrash, make);
