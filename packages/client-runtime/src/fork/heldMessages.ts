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
    readonly remove: (field: string) => void;
  };
  /** Whether the field still holds what the person sent. */
  readonly isUnchanged: (held: Held) => boolean;
  /** Whether the machine is connected and has told what other devices did to the field. */
  readonly isReady: (held: Held) => boolean;
  /** Asks `isWanted` last, because its preparations take time. */
  readonly send: (held: Held, isWanted: () => boolean) => Promise<HeldMessageResult>;
  /** Empties the field of a message that is through. */
  readonly clear: (held: Held) => void;
  readonly onNotSent: (held: Held, reason: string) => void;
  readonly onChange: (all: ReadonlyArray<Held>) => void;
}

interface Waiting<Held> {
  readonly held: Held;
  readonly isSaved: boolean;
  tries: number;
  notBefore: number;
  isOnItsWay: boolean;
}

export function createHeldMessages<Held extends HeldMessage>(app: HeldMessageApp<Held>) {
  const waiting = new Map<string, Waiting<Held>>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tellChange = () => app.onChange([...waiting.values()].map(({ held }) => held));

  const add = (held: Held, isSaved: boolean) =>
    waiting.set(held.field, { held, isSaved, tries: 0, notBefore: 0, isOnItsWay: false });

  const end = ({ field }: Held) => {
    if (!waiting.delete(field)) return;
    app.storage.remove(field);
    tellChange();
  };

  const giveUp = (held: Held, reason: string) => {
    end(held);
    app.onNotSent(held, reason);
  };

  const isEndedElsewhere = ({ held, isSaved }: Waiting<Held>) =>
    isSaved && !app.storage.all().some(({ commandId }) => commandId === held.commandId);

  async function send(one: Waiting<Held>): Promise<void> {
    const { held } = one;
    const isStillHeld = () => waiting.get(held.field) === one;
    one.isOnItsWay = true;
    const attempt = await settlePromise(() =>
      app.send(held, () => isStillHeld() && app.isUnchanged(held)),
    );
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
      if (result.isFinal || (one.tries >= MOST_TRIES && app.isReady(held))) {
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
    let pause = Infinity;
    for (const one of waiting.values()) {
      const { held } = one;
      if (one.isOnItsWay) continue;
      if (!app.isUnchanged(held)) {
        end(held);
      } else if (!app.isReady(held)) {
        one.tries = 0;
        one.notBefore = 0;
      } else if (now - held.at > OLDEST_MS) {
        giveUp(held, "It waited for more than a day. Read it again before you send it.");
      } else if (now < one.notBefore) {
        pause = Math.min(pause, one.notBefore - now);
      } else if (isEndedElsewhere(one)) {
        waiting.delete(held.field);
        tellChange();
      } else {
        void send(one);
      }
    }
    if (pause < Infinity) timer = setTimeout(look, pause);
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
      for (const held of app.storage.all()) if (!waiting.has(held.field)) add(held, true);
      if (waiting.size > 0) tellChange();
      look();
      return () => clearTimeout(timer);
    },
  };
}
