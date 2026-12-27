/** The settings of the fork on this machine: how long each kind of stop waits, and the accounts. */
import {
  FORK_WAIT_CATEGORIES,
  ForkSettings as Settings,
  type ForkSettingsPatch,
  type ForkWaitCategory,
} from "@t3tools/contracts/fork/settings";
import { patchedSettings } from "@t3tools/shared/fork/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ForkDocument from "./ForkDocument.ts";

/** What is stored: the settings, and since when each wait has its present length. */
const Stored = Schema.Struct({
  ...Settings.fields,
  waitsSince: Schema.Record(Schema.String, Schema.Finite).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
type Stored = typeof Stored.Type;

export class ForkSettings extends Context.Service<
  ForkSettings,
  {
    readonly get: Effect.Effect<Settings>;
    /** The present settings, then again after each change. */
    readonly changes: Stream.Stream<Settings>;
    readonly update: (
      patch: ForkSettingsPatch,
    ) => Effect.Effect<Settings, ForkDocument.ForkDocumentWriteError>;
    /**
     * Since when the wait has its present length. Threads that stopped earlier count from then on,
     * so that a shorter wait does not start all of them in one go.
     */
    readonly waitSince: (category: ForkWaitCategory) => Effect.Effect<number>;
  }
>()("t3/fork/ForkSettings") {}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Stored));
const encode = Schema.encodeEffect(Schema.fromJsonString(Stored));
const EMPTY = Schema.decodeSync(Stored)({});

const settingsOf = ({ waitsSince: _since, ...settings }: Stored): Settings => settings;

/** Another client was faster with these or newer settings of the same group. */
const isOlder = (before: Stored, { replace, shared }: ForkSettingsPatch) =>
  replace === true &&
  before.shared !== undefined &&
  before.shared.group === shared?.group &&
  Date.parse(before.shared.at) >= Date.parse(shared.at);

const make = Effect.gen(function* () {
  const document = yield* ForkDocument.open({ key: "settings", empty: EMPTY, decode, encode });
  const update = Effect.fn("ForkSettings.update")(function* (patch: ForkSettingsPatch) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const next = yield* document.modify((before) => {
      if (isOlder(before, patch)) return before;
      const after = patchedSettings(before, patch);
      const changed = FORK_WAIT_CATEGORIES.filter(
        (name) => after.waits[name] !== before.waits[name],
      );
      return {
        ...after,
        waitsSince: {
          ...before.waitsSince,
          ...Object.fromEntries(changed.map((name) => [name, now])),
        },
      };
    });
    return settingsOf(next);
  });
  const waitSince = Effect.fn("ForkSettings.waitSince")(function* (category: ForkWaitCategory) {
    return (yield* document.get).waitsSince[category] ?? 0;
  });
  return ForkSettings.of({
    get: Effect.map(document.get, settingsOf),
    changes: Stream.map(document.changes, settingsOf),
    update,
    waitSince,
  });
});

export const layer = Layer.effect(ForkSettings, make);
