/** The WebSocket handlers of the fork's calls. `ws.ts` merges `layer` next to its own handlers. */
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { FORK_WS_METHODS, ForkRequestError, ForkWsRpcGroup } from "@t3tools/contracts/fork/rpc";
import type {
  OrchestrationV2Command,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Stream from "effect/Stream";

import type { OrchestratorV2DispatchResult } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import { createTerminal } from "./terminalLaunch.ts";
import * as ForkAccounts from "./ForkAccounts.ts";
import * as ForkCommandStops from "./ForkCommandStops.ts";
import * as ForkFiles from "./ForkFiles.ts";
import * as ForkPush from "./ForkPush.ts";
import * as ForkRuntime from "./ForkRuntime.ts";
import * as ForkSettings from "./ForkSettings.ts";
import * as ForkShares from "./ForkShares.ts";
import * as ForkTexts from "./ForkTexts.ts";
import * as ForkThreadRules from "./ForkThreadRules.ts";
import * as ForkTrash from "./ForkTrash.ts";
import * as ForkUploads from "./ForkUploads.ts";
import * as ForkWaits from "./ForkWaits.ts";

export type ForkWsRpcTag = RpcGroup.Rpcs<typeof ForkWsRpcGroup>["_tag"];
export const FORK_WS_RPC_TAGS = Object.values(
  FORK_WS_METHODS,
) satisfies ReadonlyArray<ForkWsRpcTag>;

const deletedThreads = Effect.map(
  Effect.serviceOption(ForkRuntime.ForkRuntime),
  Option.map((services) => Context.get(services, ForkTrash.ForkTrash)),
);

/** A thread that a person deletes can come back for a while, as far as `ForkTrash` takes it. */
export const keepDeleted =
  (command: OrchestrationV2Command) =>
  <E, R>(dispatch: Effect.Effect<OrchestratorV2DispatchResult, E, R>) =>
    Effect.gen(function* () {
      const trash = yield* deletedThreads;
      if (Option.isNone(trash) || command.type !== "thread.delete" || command.onlyIfUnused) {
        return yield* dispatch;
      }
      if (!(yield* trash.value.keep(command.threadId))) return yield* dispatch;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const sequence = yield* threads.getThreadEventSequence(command.threadId);
      return { sequence, storedEvents: [] } satisfies OrchestratorV2DispatchResult;
    });

/** Deleted threads have a list of their own, and their side chats come back with them. */
export const withoutDeleted = Effect.fn("ForkWs.withoutDeleted")(function* (
  archived: ReadonlyArray<OrchestrationV2ThreadShell>,
) {
  const trash = yield* deletedThreads;
  if (Option.isNone(trash)) return archived;
  const deletedIds = yield* trash.value.deletedIds;
  return archived.filter(
    ({ id, lineage }) =>
      !deletedIds.has(id) &&
      !(lineage.sideChat && lineage.parentThreadId && deletedIds.has(lineage.parentThreadId)),
  );
});

export const layer = (sessionId: AuthSessionId) =>
  ForkWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const terminals = yield* TerminalManager;
      const runtime = yield* Effect.serviceOption(ForkRuntime.ForkRuntime);
      const files = yield* Effect.serviceOption(ForkFiles.ForkFiles);
      const uploads = yield* Effect.serviceOption(ForkUploads.ForkUploads);
      const services = Effect.fnUntraced(function* (method: ForkWsRpcTag) {
        if (Option.isSome(runtime) && Option.isSome(files) && Option.isSome(uploads)) {
          return runtime.value.pipe(
            Context.add(ForkFiles.ForkFiles, files.value),
            Context.add(ForkUploads.ForkUploads, uploads.value),
          );
        }
        return yield* new ForkRequestError({ method, message: "The fork is not running here." });
      });
      type Services = ForkRuntime.ForkServices | ForkFiles.ForkFiles | ForkUploads.ForkUploads;
      /** Runs a handler with the fork's services, and names the call in the error a client gets. */
      const run = <A, E extends { readonly message: string }>(
        method: ForkWsRpcTag,
        effect: Effect.Effect<A, E, Services>,
      ) =>
        Effect.flatMap(services(method), (context) =>
          effect.pipe(
            Effect.provide(context),
            Effect.tapError((cause) => Effect.logWarning("fork.request-failed", { method, cause })),
            Effect.mapError(({ message }) => new ForkRequestError({ method, message })),
          ),
        );
      const stream = <A>(
        method: ForkWsRpcTag,
        open: Effect.Effect<Stream.Stream<A>, never, Services>,
      ) =>
        Stream.unwrap(Effect.flatMap(services(method), (context) => Effect.provide(open, context)));

      return ForkWsRpcGroup.of({
        [FORK_WS_METHODS.settingsSubscribe]: () =>
          stream(
            FORK_WS_METHODS.settingsSubscribe,
            Effect.map(ForkSettings.ForkSettings, ({ changes }) => changes),
          ),
        [FORK_WS_METHODS.settingsUpdate]: (patch) =>
          run(
            FORK_WS_METHODS.settingsUpdate,
            Effect.flatMap(ForkSettings.ForkSettings, ({ update }) => update(patch)),
          ),
        [FORK_WS_METHODS.accountsSubscribe]: () =>
          stream(
            FORK_WS_METHODS.accountsSubscribe,
            Effect.map(ForkAccounts.ForkAccounts, ({ changes }) => changes),
          ),
        [FORK_WS_METHODS.accountsLearn]: ({ accounts }) =>
          run(
            FORK_WS_METHODS.accountsLearn,
            Effect.flatMap(ForkAccounts.ForkAccounts, ({ learn }) => learn(accounts)),
          ),
        [FORK_WS_METHODS.threadsSubscribe]: () =>
          stream(
            FORK_WS_METHODS.threadsSubscribe,
            Effect.map(ForkThreadRules.ForkThreadRules, ({ changes }) => changes),
          ),
        [FORK_WS_METHODS.threadsUpdate]: (patch) =>
          run(
            FORK_WS_METHODS.threadsUpdate,
            Effect.flatMap(ForkThreadRules.ForkThreadRules, ({ update }) => update(patch)),
          ),
        [FORK_WS_METHODS.threadsMove]: (input) =>
          run(
            FORK_WS_METHODS.threadsMove,
            Effect.flatMap(ForkWaits.ForkWaits, ({ move }) => move(input)),
          ),
        [FORK_WS_METHODS.waitsSubscribe]: () =>
          stream(
            FORK_WS_METHODS.waitsSubscribe,
            Effect.map(ForkWaits.ForkWaits, ({ changes }) => changes),
          ),
        [FORK_WS_METHODS.waitsAct]: (input) =>
          run(
            FORK_WS_METHODS.waitsAct,
            Effect.flatMap(ForkWaits.ForkWaits, ({ act }) => act(input)),
          ),
        [FORK_WS_METHODS.textsSubscribe]: ({ since }) =>
          stream(
            FORK_WS_METHODS.textsSubscribe,
            Effect.map(ForkTexts.ForkTexts, ({ changes }) => changes(since)),
          ),
        [FORK_WS_METHODS.textsWrite]: (input) =>
          run(
            FORK_WS_METHODS.textsWrite,
            Effect.flatMap(ForkTexts.ForkTexts, ({ write }) => write(input)),
          ),
        [FORK_WS_METHODS.pushRegister]: (phone) =>
          run(
            FORK_WS_METHODS.pushRegister,
            Effect.flatMap(ForkPush.ForkPush, ({ register }) => register(sessionId, phone)),
          ),
        [FORK_WS_METHODS.sharesSubscribe]: () =>
          stream(
            FORK_WS_METHODS.sharesSubscribe,
            Effect.map(ForkShares.ForkShares, ({ changes }) => changes),
          ),
        [FORK_WS_METHODS.sharesCreate]: (input) =>
          run(
            FORK_WS_METHODS.sharesCreate,
            Effect.flatMap(ForkShares.ForkShares, ({ create }) => create(input)),
          ),
        [FORK_WS_METHODS.sharesRevoke]: ({ ids }) =>
          run(
            FORK_WS_METHODS.sharesRevoke,
            Effect.flatMap(ForkShares.ForkShares, ({ revoke }) => revoke(ids)),
          ),
        [FORK_WS_METHODS.trashSubscribe]: () =>
          stream(
            FORK_WS_METHODS.trashSubscribe,
            Effect.map(ForkTrash.ForkTrash, ({ changes }) => changes),
          ),
        [FORK_WS_METHODS.trashRestore]: ({ threadIds }) =>
          run(
            FORK_WS_METHODS.trashRestore,
            Effect.flatMap(ForkTrash.ForkTrash, ({ restore }) => restore(threadIds)),
          ),
        [FORK_WS_METHODS.trashDelete]: ({ threadIds }) =>
          run(
            FORK_WS_METHODS.trashDelete,
            Effect.flatMap(ForkTrash.ForkTrash, ({ deleteNow }) => deleteNow(threadIds)),
          ),
        [FORK_WS_METHODS.terminalsCreate]: (input) =>
          createTerminal(terminals, input).pipe(
            Effect.mapError(
              ({ message }) =>
                new ForkRequestError({ method: FORK_WS_METHODS.terminalsCreate, message }),
            ),
          ),
        [FORK_WS_METHODS.terminalsRename]: (input) =>
          terminals
            .rename(input)
            .pipe(
              Effect.mapError(
                ({ message }) =>
                  new ForkRequestError({ method: FORK_WS_METHODS.terminalsRename, message }),
              ),
            ),
        [FORK_WS_METHODS.filesCreate]: (input) =>
          run(
            FORK_WS_METHODS.filesCreate,
            ForkFiles.ForkFiles.use(({ create }) => create(input)),
          ),
        [FORK_WS_METHODS.filesMove]: (input) =>
          run(
            FORK_WS_METHODS.filesMove,
            ForkFiles.ForkFiles.use(({ move }) => move(input)),
          ),
        [FORK_WS_METHODS.filesCopy]: (input) =>
          run(
            FORK_WS_METHODS.filesCopy,
            ForkFiles.ForkFiles.use(({ copy }) => copy(input)),
          ),
        [FORK_WS_METHODS.filesDelete]: (input) =>
          run(
            FORK_WS_METHODS.filesDelete,
            ForkFiles.ForkFiles.use(({ remove }) => remove(input)),
          ),
        [FORK_WS_METHODS.deletedFilesSubscribe]: () =>
          stream(
            FORK_WS_METHODS.deletedFilesSubscribe,
            Effect.map(ForkFiles.ForkFiles, ({ deleted }) => deleted),
          ),
        [FORK_WS_METHODS.deletedFilesRestore]: ({ ids }) =>
          run(
            FORK_WS_METHODS.deletedFilesRestore,
            ForkFiles.ForkFiles.use(({ restore }) => restore(ids)),
          ),
        [FORK_WS_METHODS.deletedFilesDelete]: ({ ids }) =>
          run(
            FORK_WS_METHODS.deletedFilesDelete,
            ForkFiles.ForkFiles.use(({ deleteNow }) => deleteNow(ids)),
          ),
        [FORK_WS_METHODS.uploadsStart]: (input) =>
          run(
            FORK_WS_METHODS.uploadsStart,
            ForkUploads.ForkUploads.use(({ start }) => start(input)),
          ),
        [FORK_WS_METHODS.uploadsCancel]: ({ ids }) =>
          run(
            FORK_WS_METHODS.uploadsCancel,
            ForkUploads.ForkUploads.use(({ cancel }) => cancel(ids)),
          ),
        [FORK_WS_METHODS.commandsStop]: (input) =>
          run(
            FORK_WS_METHODS.commandsStop,
            ForkCommandStops.ForkCommandStops.use(({ stop }) => stop(input)),
          ),
      });
    }),
  );
