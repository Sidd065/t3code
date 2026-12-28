/** The WebSocket handlers of the fork's calls. `ws.ts` merges `layer` next to its own handlers. */
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { FORK_WS_METHODS, ForkRequestError, ForkWsRpcGroup } from "@t3tools/contracts/fork/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Stream from "effect/Stream";

import * as ForkAccounts from "./ForkAccounts.ts";
import * as ForkPush from "./ForkPush.ts";
import * as ForkRuntime from "./ForkRuntime.ts";
import * as ForkSettings from "./ForkSettings.ts";
import * as ForkShares from "./ForkShares.ts";
import * as ForkTexts from "./ForkTexts.ts";
import * as ForkThreadRules from "./ForkThreadRules.ts";
import * as ForkWaits from "./ForkWaits.ts";

export type ForkWsRpcTag = RpcGroup.Rpcs<typeof ForkWsRpcGroup>["_tag"];
export const FORK_WS_RPC_TAGS = Object.values(
  FORK_WS_METHODS,
) satisfies ReadonlyArray<ForkWsRpcTag>;

export const layer = (sessionId: AuthSessionId) =>
  ForkWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const runtime = yield* Effect.serviceOption(ForkRuntime.ForkRuntime);
      const services = Effect.fnUntraced(function* (method: ForkWsRpcTag) {
        if (Option.isSome(runtime)) return runtime.value;
        return yield* new ForkRequestError({ method, message: "The fork is not running here." });
      });
      /** Runs a handler with the fork's services, and names the call in the error a client gets. */
      const run = <A, E extends { readonly message: string }>(
        method: ForkWsRpcTag,
        effect: Effect.Effect<A, E, ForkRuntime.ForkServices>,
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
        open: Effect.Effect<Stream.Stream<A>, never, ForkRuntime.ForkServices>,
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
      });
    }),
  );
