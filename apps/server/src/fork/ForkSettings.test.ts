import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkSettings from "./ForkSettings.ts";

// Every release opens the file of the release before it, so a saved wait has to survive that.
it.effect("keeps saved waits over a restart and fills in the ones never set", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "fork-settings-" });
    const restart = <A, E>(effect: Effect.Effect<A, E, ForkSettings.ForkSettings>) =>
      effect.pipe(
        Effect.provide(
          ForkSettings.layer.pipe(
            Layer.provide(ForkDatabase.layer),
            Layer.provide(ServerConfig.layerTest(home, home)),
          ),
        ),
      );

    yield* restart(
      Effect.flatMap(ForkSettings.ForkSettings, ({ update }) =>
        update({ waits: { agentQuestion: null, planApproval: 45 } }),
      ),
    );
    const { waits } = yield* restart(Effect.flatMap(ForkSettings.ForkSettings, ({ get }) => get));
    expect(waits).toEqual({
      accountUsedUp: 10,
      accountSignedOut: 10,
      backgroundCommand: 10,
      agentQuestion: null,
      planApproval: 45,
      permissionRequest: null,
      guestMessage: null,
    });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
