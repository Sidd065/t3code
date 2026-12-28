/**
 * The links that show a thread to people without the app, and the guests who came through them.
 * Every request of a guest asks here first, so removing a link ends it at once.
 */
import type { GuestShareId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ForkShareCreateInput,
  type ForkShareCreateResult,
  type ForkShareGuest,
  ForkShareLink,
  type ForkShares as Shares,
} from "@t3tools/contracts/fork/shares";
import { guestsMayReach, rightsOfShareId, shareId } from "@t3tools/shared/fork/shares";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { base64UrlEncode, timingSafeEqualBase64Url } from "../auth/utils.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import { GuestShareAccessError } from "../guest/GuestShareService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkDocument from "./ForkDocument.ts";
import * as ForkTunnel from "./ForkTunnel.ts";
import * as waitActions from "./waitActions.ts";

const LINKS_PER_THREAD = 20;
/** Browsers that a link remembers. A new one takes the place of the one that was away longest. */
const GUESTS_PER_LINK = 24;
const SIGNATURE_BYTES = 16;

const REFUSALS = {
  thread: "A deleted or archived thread cannot be shared.",
  host: "Nobody could open a link, because this machine has no address on the internet.",
  rights:
    "Messages go straight to the agent only in threads on OpenRouter or on a server of your own.",
  full: `A thread can have ${LINKS_PER_THREAD} links. Revoke one of them first.`,
  read: "The thread could not be read.",
} as const;

export class ForkShareError extends Schema.TaggedError<ForkShareError>()("ForkShareError", {
  reason: Schema.Literals(["thread", "host", "rights", "full", "read"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return REFUSALS[this.reason];
  }
}

/** The guest reads the message as it is. */
class LinkFullError extends GuestShareAccessError {
  override get message(): string {
    return "This link is open in too many browsers. Ask the owner for another one.";
  }
}

/** A guest whose link works at present. */
export interface Visit {
  readonly link: ForkShareLink;
  readonly guest: ForkShareGuest;
}

export class ForkShares extends Context.Service<
  ForkShares,
  {
    /** All links of this machine, then again after each change. */
    readonly changes: Stream.Stream<Shares>;
    readonly create: (
      input: ForkShareCreateInput,
    ) => Effect.Effect<ForkShareCreateResult, ForkShareError | ForkDocument.ForkDocumentWriteError>;
    /** Ends links, and what their guests wrote without an answer yet. */
    readonly revoke: (
      ids: ReadonlyArray<GuestShareId>,
    ) => Effect.Effect<void, ForkDocument.ForkDocumentWriteError>;
    /** Lets a browser in that has the link. The token is what its cookie keeps. */
    readonly join: (
      credential: string,
      name: string,
    ) => Effect.Effect<
      { readonly token: string; readonly shareId: GuestShareId },
      GuestShareAccessError
    >;
    readonly visitOf: (token: string) => Effect.Effect<Visit, GuestShareAccessError>;
    /** Counts the guest as present until the scope closes. */
    readonly stay: (visit: Visit) => Effect.Effect<void, never, Scope.Scope>;
    /** Completes when the link no longer lets this guest in. */
    readonly ended: (visit: Visit) => Effect.Effect<void>;
  }
>()("t3/fork/ForkShares") {}

/** Whether a link or a cookie is one of the fork, not one of T3 Code. */
export const isForkToken = (token: string): boolean =>
  rightsOfShareId(token.split(".", 1)[0] ?? "") !== null;

const Links = Schema.Array(ForkShareLink);
type Links = typeof Links.Type;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Links));
const encode = Schema.encodeEffect(Schema.fromJsonString(Links));

const isLive = ({ expiresAt }: ForkShareLink, now: DateTime.Utc) =>
  expiresAt === null || DateTime.toEpochMillis(now) < Date.parse(expiresAt);

const find = (links: Links, { link, guest }: Visit) =>
  links.find(({ id }) => id === link.id)?.guests.find(({ id }) => id === guest.id);

/** The guests with one more. When all places are taken by open pages, nobody makes room. */
function withGuest(
  guests: ForkShareLink["guests"],
  guest: ForkShareGuest,
  isOpen: (guestId: string) => boolean,
): ForkShareLink["guests"] {
  if (guests.length < GUESTS_PER_LINK) return [...guests, guest];
  const [awayLongest] = guests
    .filter(({ id }) => !isOpen(id))
    .sort((a, b) => Date.parse(a.seenAt) - Date.parse(b.seenAt));
  return awayLongest === undefined
    ? guests
    : [...guests.filter((other) => other !== awayLongest), guest];
}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const tunnel = yield* CloudManagedEndpointRuntime;
  const random = yield* SecureRandom.SecureRandom;
  const signer = yield* PayloadSigner.make("fork-share-signing-key");
  const actions = yield* waitActions.make;
  const document = yield* ForkDocument.open<Links>({ key: "shares", empty: [], decode, encode });
  const host = yield* SubscriptionRef.make(yield* ForkTunnel.guestHost);
  /** How many pages each guest has open now. */
  const open = yield* SubscriptionRef.make<ReadonlyMap<string, number>>(new Map());

  const invalid = new GuestShareAccessError({ reason: "invalid" });
  const inactive = new GuestShareAccessError({ reason: "inactive" });

  const sign = (text: string) => Effect.orDie(signer.sign(text));
  /** Short, because it stands in the link. 128 bits are still far beyond guessing. */
  const linkSignature = (id: string) =>
    Effect.map(sign(`link:${id}`), (signature) =>
      base64UrlEncode(Buffer.from(signature, "base64url").subarray(0, SIGNATURE_BYTES)),
    );
  const urlOf = (address: string, id: string) =>
    Effect.map(linkSignature(id), (signature) => `https://${address}/guest#${id}.${signature}`);
  const randomId = (bytes: number) => Effect.map(random.randomBytes(bytes), base64UrlEncode);

  /** The tunnel knows its address only once it is connected. */
  const findHost = Effect.gen(function* () {
    const known = yield* SubscriptionRef.get(host);
    if (known !== null) return known;
    const found = (yield* tunnel.inspectConnector)?.hostname ?? null;
    if (found !== null) yield* SubscriptionRef.set(host, found);
    return found;
  });

  const listed = Effect.fnUntraced(function* (
    links: Links,
    address: string | null,
    pages: ReadonlyMap<string, number>,
  ) {
    const titles = yield* orchestrator
      .getThreadTitles([...new Set(links.map(({ threadId }) => threadId))])
      .pipe(Effect.orElseSucceed((): Record<ThreadId, string> => ({})));
    return {
      host: address,
      links: yield* Effect.forEach(
        links,
        Effect.fnUntraced(function* (link) {
          return {
            ...link,
            url: address === null ? null : yield* urlOf(address, link.id),
            threadTitle: titles[link.threadId] ?? "",
            guests: link.guests.map((guest) => ({ ...guest, isOpen: pages.has(guest.id) })),
          };
        }),
      ),
    } satisfies Shares;
  });
  const changes = Stream.zipLatestAll(
    document.changes,
    SubscriptionRef.changes(host),
    SubscriptionRef.changes(open),
  ).pipe(
    Stream.mapEffect((present) => listed(...present)),
    Stream.changes,
  );

  const create = Effect.fn("ForkShares.create")(function* ({
    minutes,
    ...choice
  }: ForkShareCreateInput) {
    const { threadId, rights } = choice;
    const refuse = (reason: keyof typeof REFUSALS) => new ForkShareError({ reason });
    const { thread } = yield* orchestrator
      .getThreadRecords(threadId, [])
      .pipe(Effect.mapError((cause) => new ForkShareError({ reason: "read", cause })));
    if (thread.deletedAt !== null || thread.archivedAt !== null) return yield* refuse("thread");
    if (rights === "direct") {
      const accounts = yield* registry.getProviders;
      if (!guestsMayReach(accounts, thread.modelSelection)) return yield* refuse("rights");
    }
    const address = yield* findHost;
    if (address === null) return yield* refuse("host");
    const now = yield* DateTime.now;
    const link: ForkShareLink = {
      ...choice,
      id: shareId(rights, yield* randomId(16)),
      createdAt: DateTime.formatIso(now),
      expiresAt: minutes === null ? null : DateTime.formatIso(DateTime.add(now, { minutes })),
      guests: [],
    };
    const links = yield* document.modify((before) =>
      before.filter((other) => other.threadId === threadId).length < LINKS_PER_THREAD
        ? [...before, link]
        : before,
    );
    if (!links.includes(link)) return yield* refuse("full");
    return { id: link.id, url: yield* urlOf(address, link.id) };
  });

  const dismissMessages = Effect.fnUntraced(
    function* (threadId: ThreadId, linkIds: ReadonlySet<string>) {
      const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
      for (const { id, status, guest } of thread.guestShare?.messages ?? []) {
        if (status !== "pending" || guest === undefined || !linkIds.has(guest.linkId)) continue;
        yield* actions.dismissGuestMessage(threadId, id);
      }
    },
    Effect.catch((cause) => Effect.logWarning("fork.guest-messages-kept", { cause })),
  );

  const revoke = Effect.fn("ForkShares.revoke")(function* (ids: ReadonlyArray<GuestShareId>) {
    const revoked = new Set<string>(ids);
    const threadIds = new Set(
      (yield* document.get).flatMap(({ id, threadId }) => (revoked.has(id) ? [threadId] : [])),
    );
    yield* document.modify((links) => links.filter(({ id }) => !revoked.has(id)));
    yield* Effect.forEach(threadIds, (threadId) => dismissMessages(threadId, revoked), {
      discard: true,
    });
  });

  const join = Effect.fn("ForkShares.join")(
    function* (credential: string, name: string) {
      const [id = "", signature = "", more] = credential.split(".");
      const isGenuine = timingSafeEqualBase64Url(signature, yield* linkSignature(id));
      if (!isGenuine || more !== undefined) return yield* invalid;
      const now = yield* DateTime.now;
      const at = DateTime.formatIso(now);
      const guest: ForkShareGuest = { id: yield* randomId(9), name, joinedAt: at, seenAt: at };
      const pages = yield* SubscriptionRef.get(open);
      const links = yield* document.modify((before) =>
        before.map((link) =>
          link.id === id && isLive(link, now)
            ? { ...link, guests: withGuest(link.guests, guest, (guestId) => pages.has(guestId)) }
            : link,
        ),
      );
      const link = links.find((other) => other.id === id);
      if (link === undefined || !isLive(link, now)) return yield* inactive;
      if (!link.guests.includes(guest)) return yield* new LinkFullError({ reason: "used" });
      const visit = `${link.id}.${guest.id}`;
      return { token: `${visit}.${yield* sign(`guest:${visit}`)}`, shareId: link.id };
    },
    Effect.catchTags({
      ForkDocumentWriteError: (cause) => new GuestShareAccessError({ reason: "rejected", cause }),
    }),
  );

  const visitOf = Effect.fn("ForkShares.visitOf")(function* (token: string) {
    const [linkId = "", guestId = "", signature = "", more] = token.split(".");
    const isGenuine = yield* Effect.orDie(signer.verify(`guest:${linkId}.${guestId}`, signature));
    if (!isGenuine || more !== undefined) return yield* invalid;
    const link = (yield* document.get).find(({ id }) => id === linkId);
    const guest = link?.guests.find(({ id }) => id === guestId);
    if (link === undefined || guest === undefined) return yield* inactive;
    return isLive(link, yield* DateTime.now) ? { link, guest } : yield* inactive;
  });

  const countPage = (guestId: string, by: 1 | -1) =>
    SubscriptionRef.update(open, (before) => {
      const count = (before.get(guestId) ?? 0) + by;
      const others = [...before].filter(([id]) => id !== guestId);
      return new Map(count > 0 ? [...others, [guestId, count] as const] : others);
    });
  const leave = Effect.fnUntraced(function* (visit: Visit) {
    const { link, guest } = visit;
    yield* countPage(guest.id, -1);
    const seenAt = DateTime.formatIso(yield* DateTime.now);
    const left = (other: ForkShareGuest) => (other.id === guest.id ? { ...other, seenAt } : other);
    yield* document
      .modify((links) =>
        find(links, visit) === undefined
          ? links
          : links.map((other) =>
              other.id === link.id ? { ...other, guests: other.guests.map(left) } : other,
            ),
      )
      .pipe(Effect.ignore({ log: true }));
  });

  const stay = Effect.fn("ForkShares.stay")(function* (visit: Visit) {
    yield* Effect.acquireRelease(countPage(visit.guest.id, 1), () => leave(visit));
  });

  const ended = Effect.fn("ForkShares.ended")(function* (visit: Visit) {
    yield* document.changes.pipe(
      Stream.filter((links) => find(links, visit) === undefined),
      Stream.runHead,
    );
  });

  /** Drops the links that ran out, and those of deleted threads. */
  const tidy = Effect.gen(function* () {
    const links = yield* document.get;
    const now = yield* DateTime.now;
    const titles = yield* orchestrator.getThreadTitles(links.map(({ threadId }) => threadId));
    const gone = new Set(
      links.flatMap((link) => (link.threadId in titles && isLive(link, now) ? [] : [link.id])),
    );
    if (gone.size > 0) yield* document.modify((all) => all.filter(({ id }) => !gone.has(id)));
  }).pipe(Effect.catch((cause) => Effect.logWarning("fork.shares-not-tidied", { cause })));

  const nextEnd = document.changes.pipe(
    Stream.switchMap((links) => {
      const ends = links.flatMap(({ expiresAt }) =>
        expiresAt === null ? [] : [Date.parse(expiresAt)],
      );
      if (ends.length === 0) return Stream.never;
      return Stream.fromEffect(
        Effect.flatMap(DateTime.now, (now) =>
          Effect.sleep(Math.max(Math.min(...ends) - DateTime.toEpochMillis(now), 0)),
        ),
      );
    }),
  );
  const threadGone = Stream.filter(
    orchestrator.streamReactorEvents("lifecycle"),
    ({ type }) => type === "thread.deleted",
  );
  yield* forkParked(
    tidy.pipe(
      Effect.andThen(Stream.runForEach(Stream.merge(nextEnd, threadGone), () => tidy)),
      Effect.catchCause((cause) => Effect.logWarning("fork.events-lost", { cause })),
      Effect.andThen(Effect.sleep("5 seconds")),
      Effect.forever,
    ),
  );
  yield* forkParked(
    findHost.pipe(
      Effect.repeat({ schedule: Schedule.spaced("30 seconds"), until: (found) => found !== null }),
    ),
  );

  return ForkShares.of({ changes, create, revoke, join, visitOf, stay, ended });
});

export const layer = Layer.effect(ForkShares, make);
