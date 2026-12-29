/** The owner's unsent messages and notes, which all their devices share. See `fork/texts.ts`. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkText, ForkTextKind, ForkTextWriteInput } from "@t3tools/contracts/fork/texts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkDatabase from "./ForkDatabase.ts";

class ForkTextWriteError extends Schema.TaggedError<ForkTextWriteError>()("ForkTextWriteError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The text could not be saved.";
  }
}

export class ForkTexts extends Context.Service<
  ForkTexts,
  {
    /** What changed after that time, at once and even if it is nothing, then each new change. */
    readonly changes: (since: string | null) => Stream.Stream<ReadonlyArray<ForkText>>;
    /** Answers with the text that the server has now. */
    readonly write: (input: ForkTextWriteInput) => Effect.Effect<ForkText, ForkTextWriteError>;
  }
>()("t3/fork/ForkTexts") {}

interface Row {
  readonly threadId: ThreadId;
  readonly kind: ForkTextKind;
  readonly text: string;
  readonly at: string;
  readonly typedAt: string;
}

const make = Effect.gen(function* () {
  const sql = yield* ForkDatabase.ForkDatabase;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const changed = yield* PubSub.unbounded<ForkText>();
  const lock = yield* Semaphore.make(1);

  /** Devices ask for what came after a time, so no two texts may have the same one. */
  const nextTime = Effect.gen(function* () {
    const rows = yield* sql<{ readonly at: string | null }>`SELECT max(at) AS at FROM thread_text`;
    const latest = Date.parse(rows[0]?.at ?? "");
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    return DateTime.formatIso(DateTime.makeUnsafe(latest >= now ? latest + 1 : now));
  });

  const columns = sql.literal(
    `thread_id AS "threadId", kind, text, at, coalesce(typed_at, at) AS "typedAt"`,
  );
  const textsOf = (threadId: ThreadId) =>
    sql<Row>`SELECT ${columns} FROM thread_text WHERE thread_id = ${threadId}`;
  const put = Effect.fnUntraced(function* (
    threadId: ThreadId,
    kind: ForkTextKind,
    text: string,
    typed?: string,
  ) {
    const at = yield* nextTime;
    // A device whose clock is ahead must not win for hours.
    const typedAt = typed !== undefined && typed < at ? typed : at;
    const next: ForkText = { threadId, kind, text, at, typedAt };
    yield* sql`
      INSERT INTO thread_text (thread_id, kind, text, at, typed_at)
      VALUES (${threadId}, ${kind}, ${text}, ${at}, ${typedAt})
      ON CONFLICT (thread_id, kind)
      DO UPDATE SET text = excluded.text, at = excluded.at, typed_at = excluded.typed_at
    `;
    yield* PubSub.publish(changed, next);
    return next;
  });

  const write = Effect.fn("ForkTexts.write")(
    function* ({ threadId, kind, text, over, typedAt }: ForkTextWriteInput) {
      const before = (yield* textsOf(threadId)).find((row) => row.kind === kind);
      if (before === undefined && text === "") return { threadId, kind, text, at: null };
      if (before?.text === text || (before && before.text !== "" && before.at !== over)) {
        return before;
      }
      return yield* put(threadId, kind, text, typedAt);
    },
    lock.withPermits(1),
    Effect.mapError((cause) => new ForkTextWriteError({ cause })),
  );

  /** An empty text reaches the devices that still keep one, also those that connect later. */
  const drop = Effect.fn("ForkTexts.drop")(function* (threadId: ThreadId) {
    for (const { kind, text } of yield* textsOf(threadId)) {
      if (text !== "") yield* put(threadId, kind, "");
    }
  }, lock.withPermits(1));

  const changes = (since: string | null) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const news = yield* PubSub.subscribe(changed);
        const present = yield* sql<Row>`
          SELECT ${columns} FROM thread_text
          WHERE ${since === null ? sql`text <> ''` : sql`at > ${since}`}
          ORDER BY at
        `.pipe(
          Effect.tapError((cause) => Effect.logWarning("fork.texts-unread", { cause })),
          // oxlint-disable-next-line t3code/no-unbounded-retry -- a device sends no waiting message before it has heard these
          Effect.retry(Schedule.spaced("5 seconds")),
          Effect.orDie,
        );
        return Stream.concat(
          Stream.make(present),
          Stream.map(Stream.fromSubscription(news), (text) => [text]),
        );
      }),
    );

  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
      event.type === "thread.deleted"
        ? Effect.ignore(drop(event.threadId), { log: true })
        : Effect.void,
    ).pipe(
      Effect.catchCause((cause) => Effect.logWarning("fork.events-lost", { cause })),
      Effect.andThen(Effect.sleep("5 seconds")),
      Effect.forever,
    ),
  );

  return ForkTexts.of({ changes, write });
});

export const layer = Layer.effect(ForkTexts, make);
