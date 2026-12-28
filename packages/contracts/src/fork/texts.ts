/**
 * What the owner writes in a thread for themselves: the message that is not sent yet, and notes.
 * The thread's server keeps it for all their devices. No agent and no guest gets to see it.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId } from "../baseSchemas.ts";

/** A longer text stays on the device where it was written. */
export const FORK_TEXT_MAX_LENGTH = 200_000;

export const ForkTextKind = Schema.Literals(["unsent", "note"]);
export type ForkTextKind = typeof ForkTextKind.Type;

export const ForkText = Schema.Struct({
  threadId: ThreadId,
  kind: ForkTextKind,
  text: Schema.String,
  /** When the server took it. Null: it never had one. */
  at: Schema.NullOr(IsoDateTime),
  /** When it was typed, which can be long before that. Older servers do not know it. */
  typedAt: Schema.optionalKey(IsoDateTime),
});
export type ForkText = typeof ForkText.Type;

export const ForkTextsSubscribeInput = Schema.Struct({
  /**
   * The newest `at` that the device has heard of. It gets what came after that, and nothing twice.
   * Null: it knows nothing yet, and gets every text that is not empty.
   */
  since: Schema.NullOr(IsoDateTime),
});

export const ForkTextWriteInput = Schema.Struct({
  threadId: ThreadId,
  kind: ForkTextKind,
  text: Schema.String.check(Schema.isMaxLength(FORK_TEXT_MAX_LENGTH)),
  /**
   * The `at` of the text that this one was written over. When the server has another one by now
   * that is not empty, it keeps that and answers with it, so that nobody's text is lost unseen.
   */
  over: Schema.NullOr(IsoDateTime),
  typedAt: Schema.optionalKey(IsoDateTime),
});
export type ForkTextWriteInput = typeof ForkTextWriteInput.Type;
