/**
 * Everything the fork runs beside T3 Code: its services and its workers. `runtimeLayer.ts` starts
 * this one layer, so a new feature adds no line there.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkSettings from "./ForkSettings.ts";

export type ForkServices = ForkSettings.ForkSettings;

/**
 * The fork's services for the call handlers. They ask for it as an optional service, so T3 Code's
 * own tests, which build the handlers without the fork, need no change.
 */
export class ForkRuntime extends Context.Service<ForkRuntime, Context.Context<ForkServices>>()(
  "t3/fork/ForkRuntime",
) {}

const layerServices = ForkSettings.layer.pipe(Layer.provide(ForkDatabase.layer));

export const layer = Layer.effect(ForkRuntime, Effect.context<ForkServices>()).pipe(
  Layer.provide(layerServices),
);
