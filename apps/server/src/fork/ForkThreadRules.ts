/** The owner's rules for single threads: pinned to its account, its own way on, or a move. */
import {
  type ForkThreadMove,
  type ForkThreadRule,
  type ForkThreadRulePatch,
  ForkThreadRules as Rules,
} from "@t3tools/contracts/fork/accounts";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import * as ForkDocument from "./ForkDocument.ts";

export class ForkThreadRules extends Context.Service<
  ForkThreadRules,
  {
    readonly get: Effect.Effect<Rules>;
    /** The present rules, then again after each change. */
    readonly changes: Stream.Stream<Rules>;
    readonly update: (
      patch: ForkThreadRulePatch,
    ) => Effect.Effect<void, ForkDocument.ForkDocumentWriteError>;
    /** Where threads go once nothing runs in them. A null takes the move back, or ends it. */
    readonly move: (
      moves: ReadonlyMap<ThreadId, ForkThreadMove | null>,
    ) => Effect.Effect<void, ForkDocument.ForkDocumentWriteError>;
    /** Drops the rules of a thread that is gone. */
    readonly forget: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ForkDocument.ForkDocumentWriteError>;
  }
>()("t3/fork/ForkThreadRules") {}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Rules));
const encode = Schema.encodeEffect(Schema.fromJsonString(Rules));

type Change = Omit<ForkThreadRulePatch, "threadIds"> & { readonly move?: ForkThreadMove | null };

/** Leaves out what is not set, and a thread without any rule. */
function changed(rules: Rules, threadId: ThreadId, change: Change): Rules {
  const { [threadId]: before, ...others } = rules;
  const { pinned, whenAllUsedUp, move, leftAnswer }: Change = { ...before, ...change };
  const rule: ForkThreadRule = {
    ...(pinned === true ? { pinned } : {}),
    ...(whenAllUsedUp == null ? {} : { whenAllUsedUp }),
    ...(move == null ? {} : { move }),
    ...(leftAnswer === undefined ? {} : { leftAnswer }),
  };
  return Object.keys(rule).length === 0 ? others : { ...others, [threadId]: rule };
}

const make = Effect.gen(function* () {
  const document = yield* ForkDocument.open<Rules>({ key: "threads", empty: {}, decode, encode });
  return ForkThreadRules.of({
    get: document.get,
    changes: document.changes,
    update: Effect.fn("ForkThreadRules.update")(function* ({ threadIds, ...change }) {
      yield* document.modify((rules) =>
        threadIds.reduce((all, threadId) => changed(all, threadId, change), rules),
      );
    }),
    move: Effect.fn("ForkThreadRules.move")(function* (moves) {
      yield* document.modify((rules) =>
        [...moves].reduce((all, [threadId, move]) => changed(all, threadId, { move }), rules),
      );
    }),
    forget: Effect.fn("ForkThreadRules.forget")(function* (threadId) {
      yield* document.modify((rules) => {
        if (!(threadId in rules)) return rules;
        const { [threadId]: _gone, ...kept } = rules;
        return kept;
      });
    }),
  });
});

export const layer = Layer.effect(ForkThreadRules, make);
