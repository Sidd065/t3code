/**
 * The calls of the fork. `rpc.ts` merges `ForkWsRpcGroup` into `WsRpcGroup` before the scope
 * middleware, so every call here is authorized and measured like T3 Code's own.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthTerminalOperateScope,
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { TerminalOpenInput } from "../terminal.ts";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  ForkAccountMarks,
  ForkAccountsNews,
  ForkThreadRulePatch,
  ForkThreadRules,
  ForkThreadsMoveInput,
  ForkThreadsMoveResult,
} from "./accounts.ts";
import {
  ForkDeletedFile,
  ForkDeletedFilesInput,
  ForkDeletedFilesRestoreResult,
  ForkFilePlace,
  ForkFilesCreateInput,
  ForkFilesDeleteInput,
  ForkFilesDeleteResult,
  ForkFilesMoveInput,
  ForkUploadsCancelInput,
  ForkUploadsStartInput,
  ForkUploadsStartResult,
} from "./files.ts";
import { ForkPushPhone, ForkPushRegisterResult } from "./push.ts";
import { ForkSettings, ForkSettingsPatch } from "./settings.ts";
import {
  ForkShareCreateInput,
  ForkShareCreateResult,
  ForkShareRevokeInput,
  ForkShares,
} from "./shares.ts";
import { ForkText, ForkTextsSubscribeInput, ForkTextWriteInput } from "./texts.ts";
import { ForkCommandStopInput } from "./commandStops.ts";
import { ForkDeletedThread, ForkDeletedThreadsInput } from "./trash.ts";
import { ForkWait, ForkWaitActInput } from "./waits.ts";

/**
 * What a client can call on a server, as `capabilities.fork`. It goes up when a call is added that
 * a screen depends on, so that a newer client hides the screen of an older server.
 */
export const FORK_FEATURE_LEVEL = 7;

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
  terminalsCreate: "fork.terminals.create",
  terminalsRename: "fork.terminals.rename",
  filesCreate: "fork.files.create",
  filesMove: "fork.files.move",
  filesCopy: "fork.files.copy",
  filesDelete: "fork.files.delete",
  deletedFilesSubscribe: "fork.deletedFiles.subscribe",
  deletedFilesRestore: "fork.deletedFiles.restore",
  deletedFilesDelete: "fork.deletedFiles.delete",
  uploadsStart: "fork.uploads.start",
  uploadsCancel: "fork.uploads.cancel",
  commandsStop: "fork.commands.stop",
} as const;

/** The calls that stream, which a client subscribes to. */
export type ForkSubscriptionRpcTag =
  | typeof FORK_WS_METHODS.settingsSubscribe
  | typeof FORK_WS_METHODS.accountsSubscribe
  | typeof FORK_WS_METHODS.threadsSubscribe
  | typeof FORK_WS_METHODS.waitsSubscribe
  | typeof FORK_WS_METHODS.textsSubscribe
  | typeof FORK_WS_METHODS.sharesSubscribe
  | typeof FORK_WS_METHODS.trashSubscribe
  | typeof FORK_WS_METHODS.deletedFilesSubscribe;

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

const terminalName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[^\x00-\x1f\x7f]+$/),
);
const { threadId, terminalId, cwd, providerInstanceId } = TerminalOpenInput.fields;
export const ForkTerminalCreate = Schema.Struct({
  cwd,
  providerInstanceId,
  name: Schema.optional(terminalName),
  shell: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  command: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8192))),
});
const WsForkTerminalsCreateRpc = Rpc.make(FORK_WS_METHODS.terminalsCreate, {
  payload: ForkTerminalCreate,
  success: Schema.Struct({ threadId, terminalId }),
  error: forkError,
});
const WsForkTerminalsRenameRpc = Rpc.make(FORK_WS_METHODS.terminalsRename, {
  payload: Schema.Struct({ threadId, terminalId, name: terminalName }),
  success: Schema.Void,
  error: forkError,
});

const WsForkFilesCreateRpc = Rpc.make(FORK_WS_METHODS.filesCreate, {
  payload: ForkFilesCreateInput,
  success: ForkFilePlace,
  error: forkError,
});

const WsForkFilesMoveRpc = Rpc.make(FORK_WS_METHODS.filesMove, {
  payload: ForkFilesMoveInput,
  success: ForkFilePlace,
  error: forkError,
});

const WsForkFilesCopyRpc = Rpc.make(FORK_WS_METHODS.filesCopy, {
  payload: ForkFilesMoveInput,
  success: ForkFilePlace,
  error: forkError,
});

const WsForkFilesDeleteRpc = Rpc.make(FORK_WS_METHODS.filesDelete, {
  payload: ForkFilesDeleteInput,
  success: ForkFilesDeleteResult,
  error: forkError,
});

const WsForkDeletedFilesSubscribeRpc = Rpc.make(FORK_WS_METHODS.deletedFilesSubscribe, {
  payload: Schema.Struct({}),
  success: Schema.Array(ForkDeletedFile),
  error: forkError,
  stream: true,
});

const WsForkDeletedFilesRestoreRpc = Rpc.make(FORK_WS_METHODS.deletedFilesRestore, {
  payload: ForkDeletedFilesInput,
  success: ForkDeletedFilesRestoreResult,
  error: forkError,
});

const WsForkDeletedFilesDeleteRpc = Rpc.make(FORK_WS_METHODS.deletedFilesDelete, {
  payload: ForkDeletedFilesInput,
  error: forkError,
});

/** The bytes themselves go to `FORK_UPLOAD_PATH`. */
const WsForkUploadsStartRpc = Rpc.make(FORK_WS_METHODS.uploadsStart, {
  payload: ForkUploadsStartInput,
  success: ForkUploadsStartResult,
  error: forkError,
});

const WsForkUploadsCancelRpc = Rpc.make(FORK_WS_METHODS.uploadsCancel, {
  payload: ForkUploadsCancelInput,
  error: forkError,
});

/** It ends one background command of an agent. One that has ended already is no error. */
const WsForkCommandsStopRpc = Rpc.make(FORK_WS_METHODS.commandsStop, {
  payload: ForkCommandStopInput,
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
  WsForkTerminalsCreateRpc,
  WsForkTerminalsRenameRpc,
  WsForkFilesCreateRpc,
  WsForkFilesMoveRpc,
  WsForkFilesCopyRpc,
  WsForkFilesDeleteRpc,
  WsForkDeletedFilesSubscribeRpc,
  WsForkDeletedFilesRestoreRpc,
  WsForkDeletedFilesDeleteRpc,
  WsForkUploadsStartRpc,
  WsForkUploadsCancelRpc,
  WsForkCommandsStopRpc,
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
  [FORK_WS_METHODS.terminalsCreate]: AuthTerminalOperateScope,
  [FORK_WS_METHODS.terminalsRename]: AuthTerminalOperateScope,
  [FORK_WS_METHODS.filesCreate]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.filesMove]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.filesCopy]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.filesDelete]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.deletedFilesRestore]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.deletedFilesDelete]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.uploadsStart]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.uploadsCancel]: AuthFilesystemWriteScope,
  [FORK_WS_METHODS.commandsStop]: AuthOrchestrationOperateScope,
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
  [FORK_WS_METHODS.deletedFilesSubscribe]: AuthFilesystemReadScope,
} as const;

/** The label of the fork's calls in traces and metrics. */
export const FORK_RPC_AGGREGATES = Object.fromEntries(
  Object.values(FORK_WS_METHODS).map((method) => [method, "fork"]),
) as Readonly<Record<(typeof FORK_WS_METHODS)[keyof typeof FORK_WS_METHODS], "fork">>;
