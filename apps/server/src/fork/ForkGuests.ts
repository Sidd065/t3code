/**
 * T3 Code's guest service for the links of the fork. The guest page and its requests stay as they
 * are: each guest of a link gets an own instance of the service, which finds nothing but what
 * `guestWorld` lets through.
 */
import { GuestShareCreateError } from "@t3tools/contracts/guestShare";
import type { GuestStreamEvent } from "@t3tools/contracts/guestStream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RcMap from "effect/RcMap";
import * as Stream from "effect/Stream";

import * as GuestShareService from "../guest/GuestShareService.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkShares from "./ForkShares.ts";
import * as ForkTexts from "./ForkTexts.ts";
import * as ForkTrash from "./ForkTrash.ts";
import * as guestLimits from "./guestLimits.ts";
import * as guestWords from "./guestWords.ts";
import * as guestWorld from "./guestWorld.ts";

type Service = GuestShareService.GuestShareService["Service"];

/** The service of a guest remembers the pictures that its page may load. */
const KEPT_WITHOUT_A_PAGE = "10 minutes";
const ENDED: GuestStreamEvent = { type: "ended" };

const make = Effect.gen(function* () {
  const shares = yield* ForkShares.ForkShares;
  const limits = yield* guestLimits.make;
  const makeWorld = yield* guestWorld.make;
  const worlds = yield* RcMap.make({
    lookup: (token: string) => Effect.flatMap(shares.visitOf(token), makeWorld),
    idleTimeToLive: KEPT_WITHOUT_A_PAGE,
  });

  /** A call of the guest's own service, as long as the link lets the guest in. */
  const call = <Args extends ReadonlyArray<unknown>, A, E>(
    name: string,
    of: (service: Service) => (session: string, ...args: Args) => Effect.Effect<A, E>,
  ) =>
    Effect.fn(`ForkGuests.${name}`)(function* (token: string, ...args: Args) {
      yield* shares.visitOf(token);
      const ask = ({ service, session }: guestWorld.GuestWorld) => of(service)(session, ...args);
      return yield* Effect.scoped(Effect.flatMap(RcMap.get(worlds, token), ask));
    });
  const openThread = call("openThread", ({ stream }) => stream);
  const openOutput = call("openOutput", ({ commandOutput }) => commandOutput);
  const send = call("send", ({ submit }) => submit);

  const visitOfWriter = Effect.fnUntraced(function* (token: string) {
    const visit = yield* shares.visitOf(token);
    if (visit.link.rights !== "read") return visit;
    return yield* new GuestShareService.GuestShareAccessError({ reason: "rejected" });
  });

  const stream: Service["stream"] = Effect.fn("ForkGuests.stream")(function* (token, options) {
    const visit = yield* shares.visitOf(token);
    yield* shares.mayOpen(visit);
    const events = yield* openThread(token, options);
    const whilePresent = Effect.gen(function* () {
      const { rights } = yield* RcMap.get(worlds, token);
      yield* shares.stay(visit);
      return events.pipe(
        Stream.mapEffect((event): Effect.Effect<GuestStreamEvent> =>
          event.type === "view"
            ? Effect.map(rights, (present) => ({
                ...event,
                view: { ...event.view, rights: present },
              }))
            : Effect.succeed(event),
        ),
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
    // T3 Code's own guest links go through its cloud, which the fork does without.
    create: Effect.fn("ForkGuests.create")(function* () {
      return yield* new GuestShareCreateError({ reason: "disabled" });
    }),
    redeem: Effect.fn("ForkGuests.redeem")(function* ({ credential, name }) {
      return yield* shares.join(credential, guestWords.plainName(name));
    }),
    check: call("check", ({ check }) => check),
    enter: Effect.fn("ForkGuests.enter")(function* (token) {
      yield* limits.enter(yield* visitOfWriter(token));
    }),
    submit: Effect.fn("ForkGuests.submit")(function* (token, request, uploads) {
      const visit = yield* visitOfWriter(token);
      if (uploads.length > 0) yield* limits.roomForFiles(visit);
      const text = guestWords.plainText(request.text);
      // A page that closes now must not take the files of a message that is already there.
      yield* Effect.uninterruptible(send(token, { ...request, text }, uploads));
    }),
    stream,
    render: call("render", ({ render }) => render),
    item: call("item", ({ item }) => item),
    history: call("history", ({ history }) => history),
    commandOutput: Effect.fn("ForkGuests.commandOutput")(function* (token, itemId) {
      const visit = yield* shares.visitOf(token);
      const frames = yield* openOutput(token, itemId);
      return Stream.interruptWhen(frames, shares.ended(visit));
    }),
    attachment: call("attachment", ({ attachment }) => attachment),
    media: call("media", ({ media }) => media),
  });
});

export const layer = Layer.effect(GuestShareService.GuestShareService, make).pipe(
  Layer.provide(
    ForkShares.layer.pipe(
      Layer.provide(ForkTrash.layer),
      Layer.provide(ForkTexts.layer),
      Layer.provide(ForkDatabase.layer),
    ),
  ),
);
