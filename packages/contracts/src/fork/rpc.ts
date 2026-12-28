/**
 * The calls of the fork. `rpc.ts` merges `ForkWsRpcGroup` into `WsRpcGroup` before the scope
 * middleware, so every call here is authorized and measured like T3 Code's own.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import {
  ForkAccountMarks,
  ForkAccountsNews,
  ForkThreadRulePatch,
  ForkThreadRules,
  ForkThreadsMoveInput,
  ForkThreadsMoveResult,
} from "./accounts.ts";
import { ForkPushPhone, ForkPushRegisterResult } from "./push.ts";
import { ForkSettings, ForkSettingsPatch } from "./settings.ts";
import {
  ForkShareCreateInput,
  ForkShareCreateResult,
  ForkShareRevokeInput,
  ForkShares,
} from "./shares.ts";
import { ForkText, ForkTextsSubscribeInput, ForkTextWriteInput } from "./texts.ts";
import { ForkDeletedThread, ForkDeletedThreadsInput } from "./trash.ts";
import { ForkWait, ForkWaitActInput } from "./waits.ts";

/**
 * What a client can call on a server, as `capabilities.fork`. It goes up when a call is added that
 * a screen depends on, so that a newer client hides the screen of an older server.
 */
export const FORK_FEATURE_LEVEL = 3;

export const FORK_WS_METHODS = {
  settingsSubscribe: "fork.settings.subscribe",
  settingsUpdate: "fork.settings.update",
  accountsSubscribe: "fork.accounts.subscribe",
  accountsLearn: "fork.accounts.learn",
  threadsSubscribe: "fork.threads.subscribe",
  threadsUpdate: "fork.threads.update",
  threadsMove: "fork.threads.move",
  waitsSubscribe: "fork.waits.subscribe",
  waitsAct: "fork.waits.act",
  textsSubscribe: "fork.texts.subscribe",
  textsWrite: "fork.texts.write",
  pushRegister: "fork.push.register",
  sharesSubscribe: "fork.shares.subscribe",
  sharesCreate: "fork.shares.create",
  sharesRevoke: "fork.shares.revoke",
  trashSubscribe: "fork.trash.subscribe",
  trashRestore: "fork.trash.restore",
  trashDelete: "fork.trash.delete",
} as const;

/** The calls that stream, which a client subscribes to. */
export type ForkSubscriptionRpcTag =
  | typeof FORK_WS_METHODS.settingsSubscribe
  | typeof FORK_WS_METHODS.accountsSubscribe
  | typeof FORK_WS_METHODS.threadsSubscribe
  | typeof FORK_WS_METHODS.waitsSubscribe
  | typeof FORK_WS_METHODS.textsSubscribe
  | typeof FORK_WS_METHODS.sharesSubscribe
  | typeof FORK_WS_METHODS.trashSubscribe;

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

const WsForkAccountsSubscribeRpc = Rpc.make(FORK_WS_METHODS.accountsSubscribe, {
  payload: Schema.Struct({}),
  success: ForkAccountMarks,
  error: forkError,
  stream: true,
});

const WsForkAccountsLearnRpc = Rpc.make(FORK_WS_METHODS.accountsLearn, {
  payload: Schema.Struct({ accounts: ForkAccountsNews }),
  error: forkError,
});

const WsForkThreadsSubscribeRpc = Rpc.make(FORK_WS_METHODS.threadsSubscribe, {
  payload: Schema.Struct({}),
  success: ForkThreadRules,
  error: forkError,
  stream: true,
});

const WsForkThreadsUpdateRpc = Rpc.make(FORK_WS_METHODS.threadsUpdate, {
  payload: ForkThreadRulePatch,
  error: forkError,
});

const WsForkThreadsMoveRpc = Rpc.make(FORK_WS_METHODS.threadsMove, {
  payload: ForkThreadsMoveInput,
  success: ForkThreadsMoveResult,
  error: forkError,
});

const WsForkWaitsSubscribeRpc = Rpc.make(FORK_WS_METHODS.waitsSubscribe, {
  payload: Schema.Struct({}),
  success: Schema.Array(ForkWait),
  error: forkError,
  stream: true,
});

const WsForkWaitsActRpc = Rpc.make(FORK_WS_METHODS.waitsAct, {
  payload: ForkWaitActInput,
  error: forkError,
});

/** It answers at once, also when there is nothing new, and then after each change. */
const WsForkTextsSubscribeRpc = Rpc.make(FORK_WS_METHODS.textsSubscribe, {
  payload: ForkTextsSubscribeInput,
  success: Schema.Array(ForkText),
  error: forkError,
  stream: true,
});

const WsForkTextsWriteRpc = Rpc.make(FORK_WS_METHODS.textsWrite, {
  payload: ForkTextWriteInput,
  success: ForkText,
  error: forkError,
});

/** Each phone calls it when it connects, because its token and its settings can change. */
const WsForkPushRegisterRpc = Rpc.make(FORK_WS_METHODS.pushRegister, {
  payload: ForkPushPhone,
  success: ForkPushRegisterResult,
  error: forkError,
});

const WsForkSharesSubscribeRpc = Rpc.make(FORK_WS_METHODS.sharesSubscribe, {
  payload: Schema.Struct({}),
  success: ForkShares,
  error: forkError,
  stream: true,
});

const WsForkSharesCreateRpc = Rpc.make(FORK_WS_METHODS.sharesCreate, {
  payload: ForkShareCreateInput,
  success: ForkShareCreateResult,
  error: forkError,
});

const WsForkSharesRevokeRpc = Rpc.make(FORK_WS_METHODS.sharesRevoke, {
  payload: ForkShareRevokeInput,
  error: forkError,
});

const WsForkTrashSubscribeRpc = Rpc.make(FORK_WS_METHODS.trashSubscribe, {
  payload: Schema.Struct({}),
  success: Schema.Array(ForkDeletedThread),
  error: forkError,
  stream: true,
});

const WsForkTrashRestoreRpc = Rpc.make(FORK_WS_METHODS.trashRestore, {
  payload: ForkDeletedThreadsInput,
  error: forkError,
});

/** Deletes them for good. T3 Code's own `thread.delete` only puts a thread here. */
const WsForkTrashDeleteRpc = Rpc.make(FORK_WS_METHODS.trashDelete, {
  payload: ForkDeletedThreadsInput,
  error: forkError,
});

export const ForkWsRpcGroup = RpcGroup.make(
  WsForkSettingsSubscribeRpc,
  WsForkSettingsUpdateRpc,
  WsForkAccountsSubscribeRpc,
  WsForkAccountsLearnRpc,
  WsForkThreadsSubscribeRpc,
  WsForkThreadsUpdateRpc,
  WsForkThreadsMoveRpc,
  WsForkWaitsSubscribeRpc,
  WsForkWaitsActRpc,
  WsForkTextsSubscribeRpc,
  WsForkTextsWriteRpc,
  WsForkPushRegisterRpc,
  WsForkSharesSubscribeRpc,
  WsForkSharesCreateRpc,
  WsForkSharesRevokeRpc,
  WsForkTrashSubscribeRpc,
  WsForkTrashRestoreRpc,
  WsForkTrashDeleteRpc,
);

/** The fork's part of `CLIENT_GUARDED_RPC_SCOPES`: calls that a client offers only with the scope. */
export const FORK_CLIENT_GUARDED_RPC_SCOPES = {
  [FORK_WS_METHODS.settingsUpdate]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.accountsLearn]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.threadsUpdate]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.threadsMove]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.waitsAct]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.textsWrite]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.pushRegister]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.trashRestore]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.trashDelete]: AuthOrchestrationOperateScope,
  // Whoever sees the links can hand them on, so the list needs the same right as making them.
  [FORK_WS_METHODS.sharesSubscribe]: AuthAccessWriteScope,
  [FORK_WS_METHODS.sharesCreate]: AuthAccessWriteScope,
  [FORK_WS_METHODS.sharesRevoke]: AuthAccessWriteScope,
} as const;

/** The fork's reading calls, which `RPC_REQUIRED_SCOPES` on the server adds. */
export const FORK_RPC_READ_SCOPES = {
  [FORK_WS_METHODS.settingsSubscribe]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.accountsSubscribe]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.threadsSubscribe]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.waitsSubscribe]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.textsSubscribe]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.trashSubscribe]: AuthOrchestrationReadScope,
} as const;

/** The label of the fork's calls in traces and metrics. */
export const FORK_RPC_AGGREGATES = Object.fromEntries(
  Object.values(FORK_WS_METHODS).map((method) => [method, "fork"]),
) as Readonly<Record<(typeof FORK_WS_METHODS)[keyof typeof FORK_WS_METHODS], "fork">>;
