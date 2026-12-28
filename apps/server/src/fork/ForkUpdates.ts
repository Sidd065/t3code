/**
 * Installs a newer release by itself once nothing runs on this machine. T3 Code does the update,
 * with a copy of the database and a way back. The phone and the desktop app only offer theirs.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import packageJson from "../../package.json" with { type: "json" };
import * as KeepAwake from "../background/KeepAwake.ts";
import { resolveNewestVersion } from "../cli/update.ts";
import { PinnedRuntimePreflightBlockedError } from "../cloud/pinnedRuntime.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import { compareExactServiceVersions } from "../cloud/serviceProtocol.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkDocument from "./ForkDocument.ts";

/** Between two turns of a conversation, nothing runs for a moment either. */
const QUIET = "3 minutes";
const CHECK_AGAIN = "10 minutes";

/** A version that did not start is not tried again, or the server would restart for ever. */
const Tried = Schema.Struct({ version: Schema.NullOr(Schema.String) });
const decodeTried = Schema.decodeUnknownEffect(Schema.fromJsonString(Tried));
const encodeTried = Schema.encodeEffect(Schema.fromJsonString(Tried));
const isRefused = Schema.is(PinnedRuntimePreflightBlockedError);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
    if (!launcher.managed) return;
    const selfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const terminals = yield* TerminalManager.TerminalManager;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const tried = yield* ForkDocument.open<typeof Tried.Type>({
      key: "updates",
      empty: { version: null },
      decode: decodeTried,
      encode: encodeTried,
    });

    const isInUse = Effect.gen(function* () {
      const open = yield* terminals.listMetadata;
      const agents = yield* registry.getProviders;
      return (
        open.some(({ hasRunningSubprocess }) => hasRunningSubprocess) ||
        // T3 Code installs a new version of an agent's program.
        agents.some(({ updateState }) => updateState?.status === "running")
      );
    });

    const installNewest = Effect.fn("ForkUpdates.installNewest")(function* () {
      const version = yield* resolveNewestVersion("stable");
      if (compareExactServiceVersions(version, packageJson.version) <= 0) return;
      if ((yield* tried.get).version === version || (yield* isInUse)) return;
      const remember = () => tried.modify(() => ({ version })).pipe(Effect.ignore({ log: true }));
      yield* selfUpdate
        .update({ targetVersion: version }, undefined, remember)
        .pipe(Effect.tapError(({ cause }) => (isRefused(cause) ? remember() : Effect.void)));
    });

    const keepUpToDate = installNewest().pipe(
      Effect.catchCause((cause) => Effect.logWarning("fork.update-failed", { cause })),
      Effect.repeat(Schedule.spaced(CHECK_AGAIN)),
      Effect.delay(QUIET),
    );
    const activeWork = yield* KeepAwake.activeWork(KeepAwake.hasProviderWork);
    yield* forkParked(
      activeWork.pipe(
        Stream.changes,
        Stream.switchMap((isBusy) => (isBusy ? Stream.empty : Stream.fromEffect(keepUpToDate))),
        Stream.runDrain,
      ),
    );
  }),
).pipe(Layer.provide(ForkDatabase.layer));
