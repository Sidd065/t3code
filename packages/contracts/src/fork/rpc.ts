/**
 * The calls of the fork. `rpc.ts` merges `ForkWsRpcGroup` into `WsRpcGroup` before the scope
 * middleware, so every call here is authorized and measured like T3 Code's own.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { ForkSettings, ForkSettingsPatch } from "./settings.ts";

/**
 * What a client can call on a server, as `capabilities.fork`. It goes up when a call is added that
 * a screen depends on, so that a newer client hides the screen of an older server.
 */
export const FORK_FEATURE_LEVEL = 1;

export const FORK_WS_METHODS = {
  settingsSubscribe: "fork.settings.subscribe",
  settingsUpdate: "fork.settings.update",
} as const;

/** The calls that stream, which a client subscribes to. */
export type ForkSubscriptionRpcTag = typeof FORK_WS_METHODS.settingsSubscribe;

/** The server could not read or write what a call of the fork needs. Its log has the cause. */
export class ForkRequestError extends Schema.TaggedError<ForkRequestError>()("ForkRequestError", {
  method: Schema.String,
  message: Schema.String,
}) {}

const forkError = Schema.Union([ForkRequestError, EnvironmentAuthorizationError]);

const WsForkSettingsSubscribeRpc = Rpc.make(FORK_WS_METHODS.settingsSubscribe, {
  payload: Schema.Struct({}),
  success: ForkSettings,
  error: forkError,
  stream: true,
});

const WsForkSettingsUpdateRpc = Rpc.make(FORK_WS_METHODS.settingsUpdate, {
  payload: ForkSettingsPatch,
  success: ForkSettings,
  error: forkError,
});

export const ForkWsRpcGroup = RpcGroup.make(WsForkSettingsSubscribeRpc, WsForkSettingsUpdateRpc);

/** The fork's part of `CLIENT_GUARDED_RPC_SCOPES`: calls that a client offers only with the scope. */
export const FORK_CLIENT_GUARDED_RPC_SCOPES = {
  [FORK_WS_METHODS.settingsUpdate]: AuthSettingsWriteScope,
} as const;

/** The fork's reading calls, which `RPC_REQUIRED_SCOPES` on the server adds. */
export const FORK_RPC_READ_SCOPES = {
  [FORK_WS_METHODS.settingsSubscribe]: AuthOrchestrationReadScope,
} as const;

/** The label of the fork's calls in traces and metrics. */
export const FORK_RPC_AGGREGATES = Object.fromEntries(
  Object.values(FORK_WS_METHODS).map((method) => [method, "fork"]),
) as Readonly<Record<(typeof FORK_WS_METHODS)[keyof typeof FORK_WS_METHODS], "fork">>;
