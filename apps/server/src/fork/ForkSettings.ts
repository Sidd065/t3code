/** The settings of the fork on this machine: how long each kind of stop waits, and more to come. */
import { ForkSettings as Settings, type ForkSettingsPatch } from "@t3tools/contracts/fork/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ForkDatabase from "./ForkDatabase.ts";

const DOCUMENT_KEY = "settings";

export class ForkSettingsWriteError extends Schema.TaggedError<ForkSettingsWriteError>()(
  "ForkSettingsWriteError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The settings could not be saved.";
  }
}

export class ForkSettings extends Context.Service<
  ForkSettings,
  {
    readonly get: Effect.Effect<Settings>;
    /** The present settings, then again after each change. */
    readonly changes: Stream.Stream<Settings>;
    readonly update: (patch: ForkSettingsPatch) => Effect.Effect<Settings, ForkSettingsWriteError>;
  }
>()("t3/fork/ForkSettings") {}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Settings));
const encode = Schema.encodeEffect(Schema.fromJsonString(Settings));

const make = Effect.gen(function* () {
  const sql = yield* ForkDatabase.ForkDatabase;
  const lock = yield* Semaphore.make(1);
  const rows = yield* sql<{ readonly json: string }>`
    SELECT json FROM document WHERE key = ${DOCUMENT_KEY}
  `;
  const current = yield* SubscriptionRef.make(yield* decode(rows[0]?.json ?? "{}"));

  const update = Effect.fn("ForkSettings.update")(
    function* (patch: ForkSettingsPatch) {
      const before = yield* SubscriptionRef.get(current);
      const next: Settings = { ...before, waits: { ...before.waits, ...patch.waits } };
      const json = yield* encode(next);
      yield* sql`
        INSERT INTO document (key, json) VALUES (${DOCUMENT_KEY}, ${json})
        ON CONFLICT (key) DO UPDATE SET json = excluded.json
      `;
      yield* SubscriptionRef.set(current, next);
      return next;
    },
    lock.withPermits(1),
    Effect.mapError((cause) => new ForkSettingsWriteError({ cause })),
  );

  return ForkSettings.of({
    get: SubscriptionRef.get(current),
    changes: SubscriptionRef.changes(current),
    update,
  });
});

export const layer = Layer.effect(ForkSettings, make);
