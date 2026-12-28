/**
 * T3 Code's guest service, with the fork's links in front of its own. The guest page and its
 * requests stay as they are: each guest of a link gets an own instance of the service, which
 * finds nothing but what `guestWorld` lets through.
 */
import type { GuestStreamEvent } from "@t3tools/contracts/guestStream";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RcMap from "effect/RcMap";
import * as Stream from "effect/Stream";

import * as GuestShareService from "../guest/GuestShareService.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkShares from "./ForkShares.ts";
import * as guestWorld from "./guestWorld.ts";

type Service = GuestShareService.GuestShareService["Service"];

/** The service of a guest remembers the pictures that its page may load. */
const KEPT_WITHOUT_A_PAGE = "10 minutes";
const ENDED: GuestStreamEvent = { type: "ended" };

const withRights =
  (world: guestWorld.GuestWorld) =>
  (event: GuestStreamEvent): Effect.Effect<GuestStreamEvent> =>
    event.type === "view"
      ? Effect.map(world.rights, (rights) => ({ ...event, view: { ...event.view, rights } }))
      : Effect.succeed(event);

const make = Effect.gen(function* () {
  const shares = yield* ForkShares.ForkShares;
  const makeWorld = yield* guestWorld.make;
  const original = Context.get(
    yield* Layer.build(Layer.fresh(GuestShareService.layer)),
    GuestShareService.GuestShareService,
  );
  const worlds = yield* RcMap.make({
    lookup: (token: string) => Effect.flatMap(shares.visitOf(token), makeWorld),
    idleTimeToLive: KEPT_WITHOUT_A_PAGE,
  });

  /** A call of the guest's own service, or of T3 Code's when the link is one of its own. */
  const call = <Args extends ReadonlyArray<unknown>, A, E>(
    name: string,
    of: (service: Service) => (session: string, ...args: Args) => Effect.Effect<A, E>,
  ) =>
    Effect.fn(`ForkGuests.${name}`)(function* (token: string, ...args: Args) {
      if (!ForkShares.isForkToken(token)) return yield* of(original)(token, ...args);
      yield* shares.visitOf(token);
      const ask = ({ service, session }: guestWorld.GuestWorld) => of(service)(session, ...args);
      return yield* Effect.scoped(Effect.flatMap(RcMap.get(worlds, token), ask));
    });
  const openThread = call("openThread", ({ stream }) => stream);
  const openOutput = call("openOutput", ({ commandOutput }) => commandOutput);
  const send = call("send", ({ submit }) => submit);

  const stream: Service["stream"] = Effect.fn("ForkGuests.stream")(function* (token, options) {
    const events = yield* openThread(token, options);
    if (!ForkShares.isForkToken(token)) return events;
    const visit = yield* shares.visitOf(token);
    const whilePresent = Effect.gen(function* () {
      const world = yield* RcMap.get(worlds, token);
      yield* shares.stay(visit);
      return events.pipe(
        Stream.mapEffect(withRights(world)),
        Stream.merge(Stream.fromEffect(Effect.as(shares.ended(visit), ENDED)), {
          haltStrategy: "either",
        }),
        Stream.takeUntil(({ type }) => type === "ended"),
      );
    });
    // When the link ends between the two lines above, the page asks again and hears it then.
    return Stream.unwrap(whilePresent).pipe(Stream.catch(() => Stream.empty));
  });

  return GuestShareService.GuestShareService.of({
    create: original.create,
    redeem: Effect.fn("ForkGuests.redeem")(function* (request) {
      return yield* ForkShares.isForkToken(request.credential)
        ? shares.join(request.credential, request.name)
        : original.redeem(request);
    }),
    check: call("check", ({ check }) => check),
    submit: Effect.fn("ForkGuests.submit")(function* (token, request, uploads) {
      if (ForkShares.isForkToken(token)) {
        const { link } = yield* shares.visitOf(token);
        if (link.rights === "read") {
          return yield* new GuestShareService.GuestShareAccessError({ reason: "rejected" });
        }
      }
      yield* send(token, request, uploads);
    }),
    stream,
    render: call("render", ({ render }) => render),
    item: call("item", ({ item }) => item),
    history: call("history", ({ history }) => history),
    commandOutput: Effect.fn("ForkGuests.commandOutput")(function* (token, itemId) {
      const frames = yield* openOutput(token, itemId);
      if (!ForkShares.isForkToken(token)) return frames;
      const visit = yield* shares.visitOf(token);
      return Stream.interruptWhen(frames, shares.ended(visit));
    }),
    attachment: call("attachment", ({ attachment }) => attachment),
    media: call("media", ({ media }) => media),
  });
});

export const layer = Layer.effect(GuestShareService.GuestShareService, make).pipe(
  Layer.provide(ForkShares.layer.pipe(Layer.provide(ForkDatabase.layer))),
);
