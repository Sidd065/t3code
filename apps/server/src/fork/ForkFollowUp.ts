/**
 * T3 Code asks here whether a failed run goes on by itself. Then the parent of a delegated thread
 * waits for the result, instead of hearing about the failure and doing the work again. The
 * orchestrator starts before the fork's services, so `ForkWaits` puts its answer in later.
 */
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
  { readonly answer: Ref.Ref<GoesOn> }
>()("t3/fork/ForkFollowUp") {}

export const make = Effect.map(Ref.make(never), (answer) => ForkFollowUp.of({ answer }));

export const layer = Layer.effect(ForkFollowUp, make);

/** The question. The answer is no where the fork does not run, as in T3 Code's own tests. */
export const goesOnByItself = Effect.map(
  Effect.serviceOption(ForkFollowUp),
  Option.match({
    onNone: () => never,
    onSome:
      ({ answer }): GoesOn =>
      (run) =>
        Effect.flatMap(Ref.get(answer), (goesOn) => goesOn(run)),
  }),
);
