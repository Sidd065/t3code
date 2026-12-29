/**
 * Installs a newer release by itself once nothing runs on this machine. T3 Code does the update,
 * with a copy of the database and a way back. The phone and the desktop app only offer theirs.
 */
import type { ServerSelfUpdateProgressStage } from "@t3tools/contracts/server";
import { hasRunningTask } from "@t3tools/shared/fork/backgroundTasks";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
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
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkDocument from "./ForkDocument.ts";
import * as KeptTerminals from "./KeptTerminals.ts";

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
    const keptTerminals = yield* KeptTerminals.KeptTerminals;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const tried = yield* ForkDocument.open<typeof Tried.Type>({
      key: "updates",
      empty: { version: null },
      decode: decodeTried,
      encode: encodeTried,
    });

    /** T3 Code does not call it work while an agent has a command in the background. */
    const threadsAtWork = Effect.gen(function* () {
      const threadIds = yield* projections.getRecoveryThreadIds("restart-continuations");
      if (threadIds.length === 0) return [];
      const { threads } = yield* projections.getShellSnapshot({ threadIds });
      return threads.filter(hasRunningTask).map(({ id }) => id);
    });
    let waitsFor = "";

    const isInUse = Effect.gen(function* () {
      const threadIds = yield* threadsAtWork;
      const isNews = waitsFor !== threadIds.join();
      waitsFor = threadIds.join();
      if (threadIds.length > 0) {
        if (isNews) yield* Effect.logInfo("fork.update-waits", { threadIds });
        return true;
      }
      const open = yield* terminals.listMetadata;
      const agents = yield* registry.getProviders;
      const since = DateTime.subtractDuration(yield* DateTime.now, QUIET);
      return (
        open.some(({ hasRunningSubprocess, pid, updatedAt }) => {
          const typedAt = keptTerminals.typedAt(pid);
          // What runs in a terminal that is kept goes on, so only somebody who types there is in the way.
          return typedAt === undefined
            ? hasRunningSubprocess || updatedAt > DateTime.formatIso(since)
            : typedAt > DateTime.toEpochMillis(since);
        }) ||
        // T3 Code installs a new version of an agent's program.
        agents.some(({ updateState }) => updateState?.status === "running")
      );
    }).pipe(
      Effect.catch((cause) => Effect.as(Effect.logWarning("fork.update-waits", { cause }), true)),
    );

    /** The download can take minutes, in which someone may have opened a terminal. */
    const stopIfInUse = Effect.fnUntraced(function* (stage: ServerSelfUpdateProgressStage) {
      if (stage === "installing" && (yield* isInUse)) return yield* Effect.interrupt;
    });

    const installNewest = Effect.fn("ForkUpdates.installNewest")(function* () {
      const targetVersion = yield* resolveNewestVersion("stable");
      if (compareExactServiceVersions(targetVersion, packageJson.version) <= 0) return;
      if ((yield* tried.get).version === targetVersion || (yield* isInUse)) return;
      const remember = () =>
        tried.modify(() => ({ version: targetVersion })).pipe(Effect.ignore({ log: true }));
      yield* selfUpdate
        .update({ targetVersion }, stopIfInUse, remember)
        .pipe(Effect.tapError(({ cause }) => (isRefused(cause) ? remember() : Effect.void)));
    });

    const keepUpToDate = installNewest().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("fork.update-failed", { cause }),
      ),
      Effect.repeat(Schedule.spaced(CHECK_AGAIN)),
      Effect.delay(QUIET),
    );
    const activeWork = yield* KeepAwake.activeWork(KeepAwake.hasProviderRuns);
    yield* forkParked(
      activeWork.pipe(
        Stream.changes,
        Stream.switchMap((isBusy) => (isBusy ? Stream.empty : Stream.fromEffect(keepUpToDate))),
        Stream.runDrain,
      ),
    );
  }),
).pipe(Layer.provide(ForkDatabase.layer), Layer.provide(KeptTerminals.layer));
