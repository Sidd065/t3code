/**
 * T3 Code asks here whether a thread goes on by itself after a run. Then the parent of a delegated
 * thread waits for the result, instead of doing the work again or taking what the run said for it.
 * The orchestrator starts before the fork's services, so they put their answers in later.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

export type GoesOn = (run: OrchestrationV2Run) => Effect.Effect<boolean>;

const never: GoesOn = () => Effect.succeed(false);

export class ForkFollowUp extends Context.Service<
  ForkFollowUp,
  {
    /** Whether a run that failed is tried again, from `ForkWaits`. */
    readonly answer: Ref.Ref<GoesOn>;
    /** One entry for each message that a thread gets in a moment, from `ForkCommandStops`. */
    readonly toBeTold: Set<{ readonly threadId: ThreadId }>;
  }
>()("t3/fork/ForkFollowUp") {}

export const make = Effect.map(Ref.make(never), (answer) =>
  ForkFollowUp.of({ answer, toBeTold: new Set() }),
);

export const layer = Layer.effect(ForkFollowUp, make);

/** The question. The answer is no where the fork does not run, as in T3 Code's own tests. */
export const goesOnByItself = Effect.map(
  Effect.serviceOption(ForkFollowUp),
  Option.match({
    onNone: () => never,
    onSome:
      ({ answer, toBeTold }): GoesOn =>
      (run) =>
        Array.from(toBeTold).some(({ threadId }) => threadId === run.threadId)
          ? Effect.succeed(true)
          : Effect.flatMap(Ref.get(answer), (goesOn) => goesOn(run)),
  }),
);
