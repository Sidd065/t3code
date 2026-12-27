import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  PositiveInt,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { ProviderOptionSelections } from "../model.ts";
import { ModelSelection } from "../modelSelection.ts";
import { ProviderDriverKind, ProviderInstanceId } from "../providerInstance.ts";
import { ServerProviderUsageLimits } from "../providerUsageLimits.ts";

/** A model without an account: it runs on the account of its list that is next in turn. */
export const ForkStandIn = Schema.Struct({
  driver: ProviderDriverKind,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});
export type ForkStandIn = typeof ForkStandIn.Type;

/** What a thread does while no account of its list has room. */
export const ForkWhenAllUsedUp = Schema.Union([
  /** It goes on with the account that has room again first. */
  Schema.Struct({ type: Schema.Literal("waitForReset") }),
  /** It goes on with another model, mostly of another provider, and stays there. */
  Schema.Struct({ type: Schema.Literal("goOn"), standIn: ForkStandIn }),
]);
export type ForkWhenAllUsedUp = typeof ForkWhenAllUsedUp.Type;

export const ForkAccountOrder = Schema.Literals([
  /** The account whose week ends next comes first, so that little of a week is lost. */
  "weekEndsFirst",
  /** The accounts are used in the order of the list. */
  "fixed",
]);
export type ForkAccountOrder = typeof ForkAccountOrder.Type;

/** The accounts of one provider, in the order in which threads use them. */
export const ForkAccountList = Schema.Struct({
  order: ForkAccountOrder.pipe(Schema.withDecodingDefault(Effect.succeed("weekEndsFirst"))),
  /** The owner's order. An account that is missing here comes after these. */
  instanceIds: Schema.Array(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  whenAllUsedUp: ForkWhenAllUsedUp.pipe(
    Schema.withDecodingDefault(Effect.succeed({ type: "waitForReset" })),
  ),
});
export type ForkAccountList = typeof ForkAccountList.Type;

export const ForkAccountListPatch = Schema.Struct({
  order: Schema.optionalKey(ForkAccountOrder),
  instanceIds: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  whenAllUsedUp: Schema.optionalKey(ForkWhenAllUsedUp),
});
export type ForkAccountListPatch = typeof ForkAccountListPatch.Type;

/** What an account's own turns showed, beside what its provider reports. */
export const ForkAccountMark = Schema.Struct({
  /**
   * The provider refused a turn. By model, because some limits are a model's own. A turn that
   * worked afterwards ends the refusal with `until`, and `at` keeps the older one from coming back.
   */
  usedUp: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        at: IsoDateTime,
        until: IsoDateTime,
        /** The provider named no reset, so `until` is only when to try again after this many tries. */
        guess: Schema.optionalKey(PositiveInt),
      }),
    ),
  ),
  /** The provider refused the sign-in. `credential` names the one it refused. */
  signedOut: Schema.optionalKey(
    Schema.Struct({ at: IsoDateTime, credential: Schema.optionalKey(Schema.String) }),
  ),
  /** A turn after the last refused sign-in worked. */
  signedInAt: Schema.optionalKey(IsoDateTime),
  /** The owner let a thread leave this account, so the others follow without a wait until then. */
  followUntil: Schema.optionalKey(IsoDateTime),
});
export type ForkAccountMark = typeof ForkAccountMark.Type;

export const ForkAccountMarks = Schema.Record(ProviderInstanceId, ForkAccountMark);
export type ForkAccountMarks = typeof ForkAccountMarks.Type;

/** What other machines know about the same accounts. Clients pass it on. */
export const ForkAccountsNews = Schema.Record(
  ProviderInstanceId,
  Schema.Struct({
    mark: Schema.optionalKey(ForkAccountMark),
    /** Of a setup token. Its limits only come with its own turns, so no machine can ask for them. */
    limits: Schema.optionalKey(ServerProviderUsageLimits),
  }),
);
export type ForkAccountsNews = typeof ForkAccountsNews.Type;

/** The owner moved the thread. It goes there once nothing runs in it. */
export const ForkThreadMove = Schema.Struct({ to: ModelSelection, at: IsoDateTime });
export type ForkThreadMove = typeof ForkThreadMove.Type;

/** The owner's rules for one thread. */
export const ForkThreadRule = Schema.Struct({
  /** The thread never leaves its account by itself. */
  pinned: Schema.optionalKey(Schema.Literal(true)),
  /** Instead of what the list of its provider says. */
  whenAllUsedUp: Schema.optionalKey(ForkWhenAllUsedUp),
  move: Schema.optionalKey(ForkThreadMove),
  /** The question that the agent answered by itself, and that the owner leaves like that. */
  leftAnswer: Schema.optionalKey(RuntimeRequestId),
});
export type ForkThreadRule = typeof ForkThreadRule.Type;

export const ForkThreadRules = Schema.Record(ThreadId, ForkThreadRule);
export type ForkThreadRules = typeof ForkThreadRules.Type;

/** A null removes the rule. */
export const ForkThreadRulePatch = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
  pinned: Schema.optionalKey(Schema.Boolean),
  whenAllUsedUp: Schema.optionalKey(Schema.NullOr(ForkWhenAllUsedUp)),
  leftAnswer: Schema.optionalKey(RuntimeRequestId),
});
export type ForkThreadRulePatch = typeof ForkThreadRulePatch.Type;

export const ForkThreadsMoveInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
  /** Also all threads of this account, with the older ones that a client does not know about. */
  from: Schema.optionalKey(ProviderInstanceId),
  /** Null takes back the moves that did not happen yet. */
  to: Schema.NullOr(
    Schema.Struct({
      instanceId: ProviderInstanceId,
      /** Without a model, every thread keeps its own one with its options. */
      model: Schema.optionalKey(TrimmedNonEmptyString),
      options: Schema.optionalKey(ProviderOptionSelections),
    }),
  ),
});
export type ForkThreadsMoveInput = typeof ForkThreadsMoveInput.Type;

export const ForkThreadsMoveResult = Schema.Struct({
  /** These stay where they are, because the account does not have their model. */
  withoutModel: Schema.Array(ThreadId),
});
export type ForkThreadsMoveResult = typeof ForkThreadsMoveResult.Type;
