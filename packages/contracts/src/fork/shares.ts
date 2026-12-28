/**
 * Links that show one thread to people without the app. The owner picks for each link what its
 * guests see, and whether what they write waits for the owner.
 */
import * as Schema from "effect/Schema";

import {
  GuestShareId,
  IsoDateTime,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "../baseSchemas.ts";

export const FORK_SHARE_LABEL_MAX_LENGTH = 60;

/** `read`: no messages. `ask`: each one waits for the owner. `direct`: the agent gets it at once. */
export const ForkShareRights = Schema.Literals(["read", "ask", "direct"]);
export type ForkShareRights = typeof ForkShareRights.Type;

/** What was said in the thread, or everything that happened in it. */
export const ForkShareShows = Schema.Literals(["messages", "everything"]);
export type ForkShareShows = typeof ForkShareShows.Type;

/** One browser that opened the link. */
export const ForkShareGuest = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  joinedAt: IsoDateTime,
  /** When it had the thread open last. */
  seenAt: IsoDateTime,
});
export type ForkShareGuest = typeof ForkShareGuest.Type;

export const ForkShareLink = Schema.Struct({
  id: GuestShareId,
  threadId: ThreadId,
  /** For whom the link is, or empty. */
  label: TrimmedString.check(Schema.isMaxLength(FORK_SHARE_LABEL_MAX_LENGTH)),
  rights: ForkShareRights,
  shows: ForkShareShows,
  createdAt: IsoDateTime,
  /** Null: until the owner revokes it. */
  expiresAt: Schema.NullOr(IsoDateTime),
  guests: Schema.Array(ForkShareGuest),
});
export type ForkShareLink = typeof ForkShareLink.Type;

/** A link as the owner's devices list it. */
export const ForkShare = Schema.Struct({
  ...ForkShareLink.fields,
  /** Null while this machine has no address for guests. */
  url: Schema.NullOr(TrimmedNonEmptyString),
  threadTitle: Schema.String,
  guests: Schema.Array(Schema.Struct({ ...ForkShareGuest.fields, isOpen: Schema.Boolean })),
});
export type ForkShare = typeof ForkShare.Type;

export const ForkShares = Schema.Struct({
  /** The host that the links lead to. Null: nobody could open one, so none can be made. */
  host: Schema.NullOr(TrimmedNonEmptyString),
  links: Schema.Array(ForkShare),
});
export type ForkShares = typeof ForkShares.Type;

export const ForkShareCreateInput = Schema.Struct({
  threadId: ThreadId,
  label: ForkShareLink.fields.label,
  rights: ForkShareRights,
  shows: ForkShareShows,
  /** How long the link works. Null: until the owner revokes it. */
  minutes: Schema.NullOr(PositiveInt),
});
export type ForkShareCreateInput = typeof ForkShareCreateInput.Type;

export const ForkShareCreateResult = Schema.Struct({
  id: GuestShareId,
  url: TrimmedNonEmptyString,
});
export type ForkShareCreateResult = typeof ForkShareCreateResult.Type;

export const ForkShareRevokeInput = Schema.Struct({ ids: Schema.Array(GuestShareId) });
export type ForkShareRevokeInput = typeof ForkShareRevokeInput.Type;

/** Who wrote a message that came through a link. */
export const ForkGuest = Schema.Struct({
  linkId: GuestShareId,
  guestId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type ForkGuest = typeof ForkGuest.Type;
