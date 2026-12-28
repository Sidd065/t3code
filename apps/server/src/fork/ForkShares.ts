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
import { GUEST_NAME_MAX_LENGTH } from "@t3tools/contracts/guestShare";
import { guestsMayReach, shareId } from "@t3tools/shared/fork/shares";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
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
import * as ForkTrash from "./ForkTrash.ts";
import * as ForkTunnel from "./ForkTunnel.ts";
import { GuestRefusal } from "./guestLimits.ts";
import { waitingMessages } from "./guestMailbox.ts";
import * as waitActions from "./waitActions.ts";

const MINUTE_MS = 60_000;
const LINKS_PER_THREAD = 20;
/** Browsers that a link remembers. A new one takes the place of the one that was away longest. */
const GUESTS_PER_LINK = 24;
/** Until then a guest may only have a bad connection, and nobody takes its place. */
const AWAY_AFTER_MS = 10 * MINUTE_MS;
const PAGES_PER_GUEST = 8;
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
    /** Fails when the guest has too many pages open. */
    readonly mayOpen: (visit: Visit) => Effect.Effect<void, GuestShareAccessError>;
    /** Counts the guest as present until the scope closes. */
    readonly stay: (visit: Visit) => Effect.Effect<void, never, Scope.Scope>;
    /** Runs while the link still lets the guest in. Whoever revokes it waits for the end. */
    readonly whileLinked: <A, E, R>(
      visit: Visit,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | GuestShareAccessError, R>;
    /** Completes when the link no longer lets this guest in. */
    readonly ended: (visit: Visit) => Effect.Effect<void>;
  }
>()("t3/fork/ForkShares") {}

const Links = Schema.Array(ForkShareLink);
type Links = typeof Links.Type;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Links));
const encode = Schema.encodeEffect(Schema.fromJsonString(Links));

const isLive = ({ expiresAt }: ForkShareLink, now: DateTime.Utc) =>
  expiresAt === null || DateTime.toEpochMillis(now) < Date.parse(expiresAt);

/** The links of a deleted thread rest, and work again once it is back. */
const awake = (links: Links, deletedIds: ReadonlySet<ThreadId>): Links =>
  links.filter(({ threadId }) => !deletedIds.has(threadId));

const find = (links: Links, { link, guest }: Visit) =>
  links.find(({ id }) => id === link.id)?.guests.find(({ id }) => id === guest.id);

/** The guests with one more, as far as there is a place. */
function withGuest(
  guests: ForkShareLink["guests"],
  guest: ForkShareGuest,
  isOpen: (guestId: string) => boolean,
): ForkShareLink["guests"] {
  if (guests.length < GUESTS_PER_LINK) return [...guests, guest];
  const awaySince = Date.parse(guest.joinedAt) - AWAY_AFTER_MS;
  const [awayLongest] = guests
    .filter(({ id, seenAt }) => !isOpen(id) && Date.parse(seenAt) <= awaySince)
    .sort((a, b) => Date.parse(a.seenAt) - Date.parse(b.seenAt));
  return awayLongest === undefined
    ? guests
    : [...guests.filter((other) => other !== awayLongest), guest];
}

/** The owner and the agent tell guests apart by name, so nobody can take the one of another. */
function freeName(name: string, links: Links, threadId: ThreadId): string {
  const guests = links.flatMap((link) => (link.threadId === threadId ? link.guests : []));
  const taken = new Set(guests.map((guest) => guest.name.toLowerCase()));
  let free = name;
  for (let count = 2; taken.has(free.toLowerCase()); count += 1) {
    const mark = ` (${count})`;
    const short = name.slice(0, GUEST_NAME_MAX_LENGTH - mark.length);
    // Half of an emoji is no sign.
    free = `${short.replace(/[\uD800-\uDBFF]$/u, "").trimEnd()}${mark}`;
  }
  return free;
}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const tunnel = yield* CloudManagedEndpointRuntime;
  const trash = yield* ForkTrash.ForkTrash;
  const random = yield* SecureRandom.SecureRandom;
  const signer = yield* PayloadSigner.make("fork-share-signing-key");
  const actions = yield* waitActions.make;
  const document = yield* ForkDocument.open<Links>({ key: "shares", empty: [], decode, encode });
  const present = Effect.zipWith(document.get, trash.deletedIds, awake);
  const presentChanges = Stream.zipLatestWith(document.changes, trash.changes, (links, deleted) =>
    awake(links, new Set(deleted.map(({ threadId }) => threadId))),
  );
  /** One message of a guest at a time in each thread. */
  const locks = yield* KeyedLock.make<ThreadId>();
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
    presentChanges,
    SubscriptionRef.changes(host),
    SubscriptionRef.changes(open),
  ).pipe(
    // Many guests can come and go at once, and every device of the owner gets the whole list.
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.throttle({ cost: () => 1, units: 1, duration: "1 second", strategy: "shape" }),
    Stream.mapEffect((latest) => listed(...latest)),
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

  const endMessages = Effect.fnUntraced(
    function* (threadId: ThreadId, linkIds: ReadonlySet<string>) {
      const waiting = yield* waitingMessages(orchestrator, threadId);
      for (const message of waiting) {
        if (!linkIds.has(message.guest.linkId)) continue;
        const end =
          "runId" in message
            ? actions.cancelQueued(threadId, message.runId)
            : actions.dismissGuestMessage(threadId, message.messageId);
        // One that the owner answers or the agent gets at this moment is not waiting any more.
        yield* Effect.ignore(end, { log: true });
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
    yield* Effect.forEach(
      threadIds,
      (threadId) => locks.withLock(threadId, endMessages(threadId, revoked)),
      { discard: true },
    );
  });

  const join = Effect.fn("ForkShares.join")(
    function* (credential: string, name: string) {
      const [id = "", signature = "", more] = credential.split(".");
      const isGenuine = timingSafeEqualBase64Url(signature, yield* linkSignature(id));
      if (!isGenuine || more !== undefined) return yield* invalid;
      const now = yield* DateTime.now;
      const at = DateTime.formatIso(now);
      const guestId = yield* randomId(9);
      const pages = yield* SubscriptionRef.get(open);
      const deletedIds = yield* trash.deletedIds;
      const isOver = (link: ForkShareLink | undefined): link is undefined =>
        link === undefined || !isLive(link, now) || deletedIds.has(link.threadId);
      const links = yield* document.modify((before) => {
        const link = before.find((other) => other.id === id);
        if (isOver(link)) return before;
        const guest: ForkShareGuest = {
          id: guestId,
          name: freeName(name, before, link.threadId),
          joinedAt: at,
          seenAt: at,
        };
        const guests = withGuest(link.guests, guest, (other) => pages.has(other));
        if (guests === link.guests) return before;
        return before.map((other) => (other === link ? { ...link, guests } : other));
      });
      const link = links.find((other) => other.id === id);
      if (isOver(link)) return yield* inactive;
      if (!link.guests.some((guest) => guest.id === guestId)) {
        const words = "This link is open in too many browsers. Ask the owner for another one.";
        return yield* new GuestRefusal({ reason: "used", words });
      }
      const visit = `${link.id}.${guestId}`;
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
    const link = (yield* present).find(({ id }) => id === linkId);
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
    const now = yield* DateTime.now;
    const seenAt = DateTime.formatIso(now);
    const isNews = (before: ForkShareGuest | undefined) =>
      before !== undefined && DateTime.toEpochMillis(now) - Date.parse(before.seenAt) >= MINUTE_MS;
    const left = (other: ForkShareGuest) => (other.id === guest.id ? { ...other, seenAt } : other);
    yield* document
      .modify((links) =>
        isNews(find(links, visit))
          ? links.map((other) =>
              other.id === link.id ? { ...other, guests: other.guests.map(left) } : other,
            )
          : links,
      )
      .pipe(Effect.ignore({ log: true }));
  });

  const mayOpen = Effect.fn("ForkShares.mayOpen")(function* ({ guest }: Visit) {
    const pages = (yield* SubscriptionRef.get(open)).get(guest.id) ?? 0;
    if (pages < PAGES_PER_GUEST) return;
    const words = "This thread is open in too many tabs of this browser. Close one of them first.";
    return yield* new GuestRefusal({ reason: "used", words });
  });

  const stay = Effect.fn("ForkShares.stay")(function* (visit: Visit) {
    yield* Effect.acquireRelease(countPage(visit.guest.id, 1), () => leave(visit));
  });

  const whileLinked = <A, E, R>(visit: Visit, effect: Effect.Effect<A, E, R>) =>
    locks.withLock(
      visit.link.threadId,
      Effect.flatMap(present, (links): Effect.Effect<A, E | GuestShareAccessError, R> =>
        find(links, visit) === undefined ? Effect.fail(inactive) : effect,
      ),
    );

  const ended = Effect.fn("ForkShares.ended")(function* (visit: Visit) {
    yield* presentChanges.pipe(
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

  return ForkShares.of({
    changes,
    create,
    revoke,
    join,
    visitOf,
    mayOpen,
    stay,
    whileLinked,
    ended,
  });
});

export const layer = Layer.effect(ForkShares, make);
