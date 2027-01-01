import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderDriverKind } from "../providerInstance.ts";
import { ForkAccountList, ForkAccountListPatch } from "./accounts.ts";

/** Long enough for "a year"; it only keeps a typo from becoming a date that no clock reaches. */
const MAX_WAIT_MINUTES = 525_600;

/** Minutes until a thread goes on without an answer. 0 goes on at once, null waits for one. */
export const ForkWaitMinutes = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_WAIT_MINUTES })),
);
export type ForkWaitMinutes = typeof ForkWaitMinutes.Type;

/** The kinds of stop that wait for an answer, in the order in which settings list them. */
export const FORK_WAIT_CATEGORIES = [
  /** The account of the thread is used up. Then the next account that has room takes over. */
  "accountUsedUp",
  /** The sign-in of the account no longer works. Then the next account takes over. */
  "accountSignedOut",
  /** A command that still runs in the background blocks the move to an account. Then it ends. */
  "backgroundCommand",
  /** The agent asked something. Then it goes on with what it recommends. */
  "agentQuestion",
  /** A plan waits for approval. */
  "planApproval",
  /** A thread outside Full access asks for permission. */
  "permissionRequest",
  /** A message of a guest waits for approval. */
  "guestMessage",
] as const;
export const ForkWaitCategory = Schema.Literals(FORK_WAIT_CATEGORIES);
export type ForkWaitCategory = typeof ForkWaitCategory.Type;

const waitOf = (minutes: number | null) =>
  ForkWaitMinutes.pipe(Schema.withDecodingDefault(Effect.succeed(minutes)));

/** Before this option existed, every finite permission timer meant reject. */
const permissionAction = Schema.optionalKey(Schema.Literals(["approve", "reject"]));

/** How long each kind of stop waits before the thread goes on by itself. */
export const ForkWaits = Schema.Struct({
  accountUsedUp: waitOf(10),
  accountSignedOut: waitOf(10),
  backgroundCommand: waitOf(10),
  agentQuestion: waitOf(10),
  planApproval: waitOf(null),
  permissionRequest: waitOf(null),
  permissionAction,
  guestMessage: waitOf(null),
} satisfies Record<ForkWaitCategory | "permissionAction", unknown>);
export type ForkWaits = typeof ForkWaits.Type;

/** Machines with the same `group` belong to one owner, and the newest settings of them count. */
export const ForkSettingsShared = Schema.Struct({ group: TrimmedNonEmptyString, at: IsoDateTime });
export type ForkSettingsShared = typeof ForkSettingsShared.Type;

export const ForkSettings = Schema.Struct({
  /** Missing until the first change. */
  shared: Schema.optionalKey(ForkSettingsShared),
  waits: ForkWaits.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** By provider. One that is missing has the start values of `ForkAccountList`. */
  accounts: Schema.Record(ProviderDriverKind, ForkAccountList).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type ForkSettings = typeof ForkSettings.Type;

export const ForkSettingsPatch = Schema.Struct({
  shared: Schema.optionalKey(ForkSettingsShared),
  /** A copy of another machine's settings, which a machine leaves out when its own are as new. */
  replace: Schema.optionalKey(Schema.Literal(true)),
  waits: Schema.optionalKey(
    Schema.Struct({
      accountUsedUp: Schema.optionalKey(ForkWaitMinutes),
      accountSignedOut: Schema.optionalKey(ForkWaitMinutes),
      backgroundCommand: Schema.optionalKey(ForkWaitMinutes),
      agentQuestion: Schema.optionalKey(ForkWaitMinutes),
      planApproval: Schema.optionalKey(ForkWaitMinutes),
      permissionRequest: Schema.optionalKey(ForkWaitMinutes),
      permissionAction,
      guestMessage: Schema.optionalKey(ForkWaitMinutes),
    } satisfies Record<ForkWaitCategory | "permissionAction", unknown>),
  ),
  accounts: Schema.optionalKey(Schema.Record(ProviderDriverKind, ForkAccountListPatch)),
});
export type ForkSettingsPatch = typeof ForkSettingsPatch.Type;
