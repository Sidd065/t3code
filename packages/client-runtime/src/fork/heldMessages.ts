// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- plain callbacks of the apps' own stores, outside an Effect runtime
/**
 * Messages that were sent while their machine was away. Each stays in its field and goes out by
 * itself once the machine is back, unless the field holds something else by then.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Cause from "effect/Cause";

import { isLostTransportCause } from "../rpc/client.ts";
import { settlePromise, squashAtomCommandFailure } from "../state/runtime.ts";
import {
  shouldRetryThreadOutboxDelivery,
  threadOutboxRetryDelayMs,
} from "../state/threadOutbox.ts";
import { failureText } from "./failureText.ts";

const OLDEST_MS = 24 * 60 * 60_000;
/** On one connection. The next one counts from the start. */
const MOST_TRIES = 5;

export interface HeldMessage {
  /** Where it stands: the thread, or the draft of a new one. A field holds one message. */
  readonly field: string;
  readonly environmentId: EnvironmentId;
  /** Stays the same in every try, so that the machine takes the message once. */
  readonly commandId: string;
  /** When the person sent it, in epoch milliseconds. */
  readonly at: number;
  /** A message of this app may be on its way to the thread, so a new one there says nothing. */
  readonly isAfterOwn?: boolean;
}

export type HeldMessageResult =
  | "sent"
  /** Nothing was sent, for example because an earlier message of the thread is on its way. */
  | "busy"
  /** Final when another try would end the same way. */
  | { readonly reason: string; readonly isFinal: boolean };

/** A broken connection is a reason to try again, and a refusal is not. */
export const notSent = (failure: { readonly cause: Cause.Cause<unknown> }): HeldMessageResult => ({
  reason: failureText(failure),
  isFinal:
    !isLostTransportCause(failure.cause) &&
    !shouldRetryThreadOutboxDelivery(squashAtomCommandFailure(failure)),
});

export interface HeldMessageApp<Held extends HeldMessage> {
  /** Keeps them over a restart, for every window of the app. */
  readonly storage: {
    readonly all: () => ReadonlyArray<Held>;
    /** False when there was no room. Then it is held for as long as the app runs. */
    readonly save: (held: Held) => boolean;
    readonly remove: (held: Held) => void;
  };
  /** Whether the field still holds what the person sent. */
  readonly isUnchanged: (held: Held) => boolean;
  /** Whether the machine is connected and has told what other devices did meanwhile. */
  readonly isReady: (held: Held) => boolean;
  /** Whether the thread got another message since the person sent this one. */
  readonly isOvertaken: (held: Held) => boolean;
  /** Asks `isWanted` after its preparations, because they take time, and then calls `onLeave`. */
  readonly send: (
    held: Held,
    isWanted: () => boolean,
    onLeave: () => void,
  ) => Promise<HeldMessageResult>;
  /** Empties the field of a message that is through. */
  readonly clear: (held: Held) => void;
  readonly onNotSent: (held: Held, reason: string) => void;
  readonly onChange: (all: ReadonlyArray<Held>) => void;
}

interface Waiting<Held> {
  readonly held: Held;
  readonly isSaved: boolean;
  isAfterOwn: boolean;
  tries: number;
  notBefore: number;
  isOnItsWay: boolean;
}

export function createHeldMessages<Held extends HeldMessage>(app: HeldMessageApp<Held>) {
  const waiting = new Map<string, Waiting<Held>>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tellChange = () => app.onChange([...waiting.values()].map(({ held }) => held));

  const add = (held: Held, isSaved: boolean) =>
    waiting.set(held.field, {
      held,
      isSaved,
      isAfterOwn: held.isAfterOwn ?? false,
      tries: 0,
      notBefore: 0,
      isOnItsWay: false,
    });

  const end = (held: Held) => {
    if (!waiting.delete(held.field)) return;
    app.storage.remove(held);
    tellChange();
  };

  const giveUp = (held: Held, reason: string) => {
    end(held);
    app.onNotSent(held, reason);
  };

  const isEndedElsewhere = ({ held, isSaved }: Waiting<Held>) =>
    isSaved && !app.storage.all().some(({ commandId }) => commandId === held.commandId);

  const isOvertaken = ({ held, isAfterOwn }: Waiting<Held>) => !isAfterOwn && app.isOvertaken(held);

  async function send(one: Waiting<Held>): Promise<void> {
    const { held } = one;
    const isStillHeld = () => waiting.get(held.field) === one;
    const isWanted = () =>
      isStillHeld() && app.isUnchanged(held) && !isEndedElsewhere(one) && !isOvertaken(one);
    const onLeave = () => {
      if (one.isAfterOwn) return;
      one.isAfterOwn = true;
      if (one.isSaved) app.storage.save({ ...held, isAfterOwn: true });
    };
    one.isOnItsWay = true;
    const attempt = await settlePromise(() => app.send(held, isWanted, onLeave));
    one.isOnItsWay = false;
    const result: HeldMessageResult =
      attempt._tag === "Success" ? attempt.value : { reason: failureText(attempt), isFinal: false };
    if (result === "sent") {
      if (isStillHeld()) end(held);
      // Something typed in the last moment is a new message.
      if (app.isUnchanged(held)) app.clear(held);
      return;
    }
    if (!isStillHeld()) return;
    if (result !== "busy") {
      one.tries += 1;
      // A machine that has gone away meanwhile did not refuse it.
      if (app.isReady(held) && (result.isFinal || one.tries >= MOST_TRIES)) {
        return giveUp(held, result.reason);
      }
    }
    one.notBefore = Date.now() + threadOutboxRetryDelayMs(one.tries);
    look();
  }

  /** Runs after everything that can matter: an edit, a connection, the end of a pause. */
  function look(): void {
    clearTimeout(timer);
    const now = Date.now();
    let next = Infinity;
    for (const one of waiting.values()) {
      const { held } = one;
      const oldAt = held.at + OLDEST_MS;
      if (!app.isUnchanged(held)) {
        end(held);
      } else if (one.isOnItsWay) {
        continue;
      } else if (now < oldAt && !app.isReady(held)) {
        one.tries = 0;
        one.notBefore = 0;
        next = Math.min(next, oldAt);
      } else if (now < oldAt && now < one.notBefore) {
        next = Math.min(next, one.notBefore);
      } else if (isEndedElsewhere(one)) {
        waiting.delete(held.field);
        tellChange();
      } else if (now >= oldAt) {
        giveUp(held, "It waited for a day. Read it again before you send it.");
      } else if (isOvertaken(one)) {
        giveUp(
          held,
          "The thread got another message meanwhile. Read yours again before you send it.",
        );
      } else {
        void send(one);
      }
    }
    if (next < Infinity) timer = setTimeout(look, next - now);
  }

  return {
    look,
    hold: (held: Held) => {
      add(held, app.storage.save(held));
      tellChange();
      look();
    },
    /** The person takes it back. A command that has left can still arrive. */
    release: (field: string) => {
      const one = waiting.get(field);
      if (one !== undefined) end(one.held);
    },
    start: () => {
      for (const held of app.storage.all()) {
        if (waiting.has(held.field)) continue;
        if (app.isUnchanged(held)) {
          add(held, true);
          continue;
        }
        app.storage.remove(held);
        app.onNotSent(
          held,
          "The app could not keep all of it while it was closed. Read it again before you send it.",
        );
      }
      if (waiting.size > 0) tellChange();
      look();
      return () => clearTimeout(timer);
    },
  };
}
