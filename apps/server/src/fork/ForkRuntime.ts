/**
 * Everything the fork runs beside T3 Code: its services and its workers. `runtimeLayer.ts` starts
 * this one layer, so a new feature adds no line there.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ForkAccounts from "./ForkAccounts.ts";
import * as ForkCommandStops from "./ForkCommandStops.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkFirebase from "./ForkFirebase.ts";
import * as ForkHistory from "./ForkHistory.ts";
import * as ForkPush from "./ForkPush.ts";
import * as ForkSettings from "./ForkSettings.ts";
import * as ForkShares from "./ForkShares.ts";
import * as ForkTexts from "./ForkTexts.ts";
import * as ForkThreadRules from "./ForkThreadRules.ts";
import * as ForkTrash from "./ForkTrash.ts";
import * as ForkWaits from "./ForkWaits.ts";

export type ForkServices =
  | ForkAccounts.ForkAccounts
  | ForkCommandStops.ForkCommandStops
  | ForkPush.ForkPush
  | ForkSettings.ForkSettings
  | ForkShares.ForkShares
  | ForkTexts.ForkTexts
  | ForkThreadRules.ForkThreadRules
  | ForkTrash.ForkTrash
  | ForkWaits.ForkWaits;

/**
 * The fork's services for the call handlers. They ask for it as an optional service, so T3 Code's
 * own tests, which build the handlers without the fork, need no change.
 */
export class ForkRuntime extends Context.Service<ForkRuntime, Context.Context<ForkServices>>()(
  "t3/fork/ForkRuntime",
) {}

/** The services that need nothing beyond T3 Code's threads and accounts. */
export const layerServices = Layer.merge(ForkWaits.layer, ForkTexts.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(ForkAccounts.layer, ForkSettings.layer, ForkThreadRules.layer)),
);

export const layer = Layer.merge(
  Layer.effect(ForkRuntime, Effect.context<ForkServices>()),
  ForkHistory.layer,
).pipe(
  Layer.provide(
    Layer.mergeAll(ForkPush.layer, ForkShares.layer, ForkCommandStops.layer).pipe(
      Layer.provideMerge(ForkTrash.layer),
      Layer.provideMerge(layerServices),
    ),
  ),
  Layer.provide(Layer.merge(ForkDatabase.layer, ForkFirebase.layer)),
);
