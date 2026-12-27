/** A small JSON document of the fork's database that stays in memory, such as the settings. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ForkDatabase from "./ForkDatabase.ts";

export class ForkDocumentWriteError extends Schema.TaggedError<ForkDocumentWriteError>()(
  "ForkDocumentWriteError",
  { key: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return "The change could not be saved.";
  }
}

export interface ForkDocument<A> {
  readonly get: Effect.Effect<A>;
  /** The present content, then again after each change. */
  readonly changes: Stream.Stream<A>;
  /** Saves what `change` returns. The same value again saves nothing. */
  readonly modify: (change: (current: A) => A) => Effect.Effect<A, ForkDocumentWriteError>;
}

export const open = Effect.fn("ForkDocument.open")(function* <A>(input: {
  readonly key: string;
  readonly empty: A;
  readonly decode: (json: string) => Effect.Effect<A, Schema.SchemaError>;
  readonly encode: (value: A) => Effect.Effect<string, Schema.SchemaError>;
}) {
  const { key } = input;
  const sql = yield* ForkDatabase.ForkDatabase;
  const lock = yield* Semaphore.make(1);
  const save = (documentKey: string, json: string) => sql`
    INSERT INTO document (key, json) VALUES (${documentKey}, ${json})
    ON CONFLICT (key) DO UPDATE SET json = excluded.json
  `;
  const stored = (yield* sql<{ readonly json: string }>`
    SELECT json FROM document WHERE key = ${key}
  `)[0]?.json;
  const present =
    stored === undefined
      ? input.empty
      : yield* input.decode(stored).pipe(
          // A server that does not start helps nobody, and the text stays for a look.
          Effect.catch((cause) =>
            Effect.logError("fork.document-unreadable", { key, cause }).pipe(
              Effect.andThen(save(`${key}.unreadable`, stored)),
              Effect.as(input.empty),
            ),
          ),
        );
  const current = yield* SubscriptionRef.make(present);
  return {
    get: SubscriptionRef.get(current),
    changes: SubscriptionRef.changes(current),
    modify: Effect.fn("ForkDocument.modify")(
      function* (change: (current: A) => A) {
        const before = yield* SubscriptionRef.get(current);
        const next = change(before);
        if (next === before) return before;
        yield* save(key, yield* input.encode(next));
        yield* SubscriptionRef.set(current, next);
        return next;
      },
      lock.withPermits(1),
      Effect.mapError((cause) => new ForkDocumentWriteError({ key, cause })),
    ),
  } satisfies ForkDocument<A>;
});
