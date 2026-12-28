import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, ThreadId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ModelSelection } from "../modelSelection.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import { FORK_WAIT_CATEGORIES } from "./settings.ts";

export const ForkWaitReason = Schema.Literals([
  ...FORK_WAIT_CATEGORIES,
  /** An error that passes by itself, such as an overloaded provider. It has no setting. */
  "temporaryError",
  /** The owner moved the thread, and its turn has to end first. */
  "move",
]);
export type ForkWaitReason = typeof ForkWaitReason.Type;

/** What happens when the wait is over. */
export const ForkWaitStep = Schema.Union([
  /** The agent goes on with this account and model. The same account means that it has room again. */
  Schema.Struct({ type: Schema.Literal("goOn"), selection: ModelSelection }),
  /** The agent hears that no answer came, and goes on with what it recommends. */
  Schema.Struct({ type: Schema.Literal("answer") }),
  Schema.Struct({ type: Schema.Literal("implementPlan") }),
  Schema.Struct({ type: Schema.Literal("allow") }),
  Schema.Struct({ type: Schema.Literal("decline") }),
]);
export type ForkWaitStep = typeof ForkWaitStep.Type;

/** A thread that stopped, and how it goes on by itself. */
export const ForkWait = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  reason: ForkWaitReason,
  /** When the thread stopped. */
  since: IsoDateTime,
  /** When `step` happens by itself. Null waits for a person. */
  goesOnAt: Schema.NullOr(IsoDateTime),
  /** Null while there is nothing to go on with, such as no other account. */
  step: Schema.NullOr(ForkWaitStep),
  /** The account and model that could take over right now, when `step` names another or later one. */
  takeOver: Schema.optionalKey(ModelSelection),
  /** The account that is used up, signed out or failing. */
  instanceId: Schema.optionalKey(ProviderInstanceId),
  /** When that account has room again. */
  instanceFreeAt: Schema.optionalKey(IsoDateTime),
  /** The owner said to wait, so the setting for this kind of stop does not count. */
  held: Schema.optionalKey(Schema.Literal(true)),
  /** A guest's message started the turn, so only the owner takes it to an account of theirs. */
  guest: Schema.optionalKey(Schema.Literal(true)),
  /** What still runs in the background and ends when the thread leaves its account. */
  running: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Which try comes next, after this many errors in a row. */
  attempt: Schema.optionalKey(PositiveInt),
  /** When the first of those errors came. */
  failingSince: Schema.optionalKey(IsoDateTime),
  /** Why the last try to go on did not work. */
  refusal: Schema.optionalKey(Schema.String),
});
export type ForkWait = typeof ForkWait.Type;

export const ForkWaitActInput = Schema.Struct({
  waitId: TrimmedNonEmptyString,
  action: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("goOnNow"),
      /** Instead of the account and model that the wait names. */
      selection: Schema.optionalKey(ModelSelection),
      /** Also every other thread that stopped, or will stop, on the same account. */
      everyThread: Schema.optionalKey(Schema.Literal(true)),
    }),
    /** Stops the clock. A used-up account still goes on at its own reset. */
    Schema.Struct({ type: Schema.Literal("hold") }),
    Schema.Struct({ type: Schema.Literal("release") }),
    /** The owner is writing an answer, so the question gets its whole time again. */
    Schema.Struct({ type: Schema.Literal("answering") }),
  ]),
});
export type ForkWaitActInput = typeof ForkWaitActInput.Type;
