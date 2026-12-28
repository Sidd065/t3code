/**
 * Notifications on the owner's phones. Google delivers them, so a server encrypts each one with a
 * key that the phone made for it. What the owner taps or types there comes back under the same key.
 */
import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ForkWaitActInput } from "./waits.ts";

/** Takes a `ForkPushPost` as JSON, because the app has no connection while it is closed. */
export const FORK_PUSH_POST_PATH = "/api/fork/phone";

const ForkPushDeviceId = TrimmedNonEmptyString.check(Schema.isMaxLength(100));

/** Where Firebase delivers to one installation of the app. */
const ForkPushToken = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));

export const ForkPushPhone = Schema.Struct({
  deviceId: ForkPushDeviceId,
  token: ForkPushToken,
  /** 32 random bytes in Base64. Whoever has it can read the notifications and answer them. */
  key: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{43}=$/)),
  /** Also when a thread finished, not only when it stopped or needs the owner. */
  finished: Schema.Boolean,
  /** How the owner reads a time, because the server writes the texts. */
  timeZone: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  hour12: Schema.Boolean,
});
export type ForkPushPhone = typeof ForkPushPhone.Type;

export const ForkPushRegisterResult = Schema.Struct({
  /** False: this machine has no Firebase key, so it cannot send anything. */
  ready: Schema.Boolean,
});

/** What one tap does. The phone sends it back as it got it. */
export const ForkPushAction = Schema.Union([
  /** An option of the agent's only question, by its place in the list. */
  Schema.Struct({ type: Schema.Literal("choose"), option: NonNegativeInt }),
  Schema.Struct({
    type: Schema.Literal("decide"),
    decision: Schema.Literals(["accept", "decline"]),
  }),
  Schema.Struct({ type: Schema.Literal("implementPlan") }),
  /** Sends or dismisses what guests wrote, up to the message that the alert is named after. */
  Schema.Struct({ type: Schema.Literal("guests"), send: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("wait"), wait: ForkWaitActInput }),
  /** What the owner typed. */
  Schema.Struct({ type: Schema.Literal("write"), text: TrimmedNonEmptyString }),
]);
export type ForkPushAction = typeof ForkPushAction.Type;

/** Android lets the owner switch each of them off, or give it a sound of its own. */
export const ForkPushChannel = Schema.Literals(["needsYou", "stopped", "finished"]);

/** What guests wrote has a place of its own beside the other news of the thread. */
const ForkPushAbout = Schema.optionalKey(Schema.Literal("guests"));

/** What a server sends to a phone, encrypted. */
export const ForkPushMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("show"),
    threadId: ThreadId,
    about: ForkPushAbout,
    /** Google can change the order. The phone ignores what is older than its last message. */
    at: NonNegativeInt,
    alertId: TrimmedNonEmptyString,
    channel: ForkPushChannel,
    title: Schema.String,
    text: Schema.String,
    /** A changed text, or one more thread that stopped for the same reason. */
    silent: Schema.Boolean,
    buttons: Schema.Array(
      Schema.Struct({
        label: Schema.String,
        action: ForkPushAction,
        /** Whoever finds the locked phone can tap the others. */
        needsUnlock: Schema.optionalKey(Schema.Literal(true)),
      }),
    ),
    /** The phone offers a text field, with these answers to pick from. */
    reply: Schema.NullOr(
      Schema.Struct({ label: Schema.String, choices: Schema.Array(Schema.String) }),
    ),
  }),
  /** Nothing about the thread is news any more. */
  Schema.Struct({
    type: Schema.Literal("clear"),
    threadId: ThreadId,
    about: ForkPushAbout,
    at: NonNegativeInt,
  }),
  Schema.Struct({ type: Schema.Literal("test") }),
]);
export type ForkPushMessage = typeof ForkPushMessage.Type;

/** What a phone posts to `FORK_PUSH_POST_PATH`. */
export const ForkPushPost = Schema.Struct({
  deviceId: ForkPushDeviceId,
  /** A `ForkPushPostContent`, encrypted. */
  box: Schema.String,
});
export type ForkPushPost = typeof ForkPushPost.Type;

export const ForkPushPostContent = Schema.Union([
  /** An answer from a notification. */
  Schema.Struct({
    type: Schema.Literal("act"),
    /** Stays the same when the phone posts it again, so that nothing happens twice. */
    id: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
    threadId: ThreadId,
    alertId: TrimmedNonEmptyString,
    action: ForkPushAction,
  }),
  /** Firebase gave the phone another token while the app was closed. */
  Schema.Struct({ type: Schema.Literal("token"), token: ForkPushToken }),
  /** Google dropped messages because the phone was away for too long. */
  Schema.Struct({ type: Schema.Literal("sendAgain") }),
  /** Asks for a `test` message, which proves both ways. */
  Schema.Struct({ type: Schema.Literal("test") }),
  /** The owner does not want notifications from here any more, or took the machine off the phone. */
  Schema.Struct({ type: Schema.Literal("remove") }),
]);
export type ForkPushPostContent = typeof ForkPushPostContent.Type;

/** The answer to a post. The status 410 instead means that the server does not know the phone. */
export const ForkPushPostResult = Schema.Struct({
  /** Null: it is done. Otherwise the reason why not, for the owner. */
  refusal: Schema.NullOr(Schema.String),
});
export type ForkPushPostResult = typeof ForkPushPostResult.Type;
