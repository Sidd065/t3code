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

    // Machines of one owner pass their settings on, and the ones that arrive late are the older ones.
    const from = (at: string, agentQuestion: number) =>
      ({ replace: true, shared: { group: "mine", at }, waits: { agentQuestion } }) as const;
    const copied = yield* restart(
      Effect.gen(function* () {
        const { update } = yield* ForkSettings.ForkSettings;
        yield* update(from("2026-12-27T12:00:00.000Z", 20));
        return yield* update(from("2026-12-27T11:00:00.000Z", 5));
      }),
    );
    expect(copied.waits).toMatchObject({ agentQuestion: 20, planApproval: 45 });

    yield* restart(
      Effect.flatMap(ForkSettings.ForkSettings, ({ update }) =>
        update({ waits: { permissionRequest: 20, permissionAction: "approve" } }),
      ),
    );
    const saved = yield* restart(Effect.flatMap(ForkSettings.ForkSettings, ({ get }) => get));
    expect(saved.waits).toMatchObject({ permissionRequest: 20, permissionAction: "approve" });

    // Older clients send full copies and promise rejection when changing the delay.
    yield* restart(
      Effect.gen(function* () {
        const { update } = yield* ForkSettings.ForkSettings;
        const same = yield* update({
          replace: true,
          waits: { permissionRequest: 20, agentQuestion: 5 },
        });
        expect(same.waits.permissionAction).toBe("approve");
        const changed = yield* update({ replace: true, waits: { permissionRequest: 0 } });
        expect(changed.waits.permissionAction).toBe("reject");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
