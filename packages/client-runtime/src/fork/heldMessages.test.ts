import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  createHeldMessages,
  type HeldMessage,
  type HeldMessageResult,
  notSent,
} from "./heldMessages.ts";

interface Message extends HeldMessage {
  readonly text: string;
}

const FIELD = "thread";
const HOUR_MS = 60 * 60_000;
const LOST: HeldMessageResult = { reason: "The connection broke.", isFinal: false };

/** An app with one machine, which takes each command once. */
function makeLaptop({ hasRoom = true } = {}) {
  const kept = new Map<string, Message>();
  const received = new Map<string, string>();
  const notices: Array<string> = [];
  let isConnected = false;
  let newestAt = 0;
  let answer: () => HeldMessageResult | Promise<HeldMessageResult> = () => "sent";
  let preparations = Promise.resolve();
  let tries = 0;
  const now = () => vi.getMockedSystemTime()?.valueOf() ?? 0;
  const open = (field = "") => {
    let shown: ReadonlyArray<Message> = [];
    const messages = createHeldMessages<Message>({
      storage: {
        all: () => [...kept.values()],
        save: (held) => hasRoom && Boolean(kept.set(held.field, held)),
        remove: ({ commandId }) => {
          for (const [name, held] of kept) if (held.commandId === commandId) kept.delete(name);
        },
      },
      isUnchanged: ({ text }) => field === text,
      isReady: () => isConnected,
      isOvertaken: ({ at }) => newestAt > at,
      send: async ({ commandId, text }, isWanted, onLeave) => {
        await preparations;
        if (!isWanted()) return "busy";
        onLeave();
        tries += 1;
        if (!received.has(commandId)) newestAt = now();
        received.set(commandId, text);
        return answer();
      },
      clear: () => (field = ""),
      onNotSent: (_held, reason) => notices.push(reason),
      onChange: (all) => (shown = all),
    });
    return {
      stop: messages.start(),
      field: () => field,
      isHeld: () => shown.length > 0,
      type: (text: string) => {
        field = text;
        messages.look();
      },
      enter: () =>
        messages.hold({
          field: FIELD,
          environmentId: EnvironmentId.make("machine"),
          commandId: `command-${received.size + kept.size}-${field}`,
          at: now(),
          text: field,
        }),
      escape: () => messages.release(FIELD),
      look: messages.look,
    };
  };
  let app = open();
  return {
    notices,
    open,
    field: () => app.field(),
    isHeld: () => app.isHeld(),
    received: () => [...received.values()],
    tries: () => tries,
    type: (text: string) => app.type(text),
    enter: () => app.enter(),
    escape: () => app.escape(),
    connect: async () => {
      isConnected = true;
      app.look();
      await vi.advanceTimersByTimeAsync(0);
    },
    disconnect: () => {
      isConnected = false;
      app.look();
    },
    restart: (field = app.field()) => {
      app.stop();
      app = open(field);
    },
    phoneSends: () => (newestAt = now()),
    machineAnswers: (next: typeof answer) => (answer = next),
    uploadsUntil: (done: Promise<void>) => (preparations = done),
  };
}

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-28T12:00:00.000Z") }));
afterEach(() => void vi.useRealTimers());

it("sends a message once the machine is back, also after a restart of the app", async () => {
  const laptop = makeLaptop();
  laptop.type("Run the tests");
  laptop.enter();
  await vi.advanceTimersByTimeAsync(HOUR_MS);
  laptop.restart();
  expect(laptop.isHeld()).toBe(true);
  expect(laptop.received()).toEqual([]);

  await laptop.connect();
  expect(laptop.received()).toEqual(["Run the tests"]);
  expect(laptop.field()).toBe("");
  expect(laptop.isHeld()).toBe(false);

  laptop.type("Run the tests");
  laptop.restart();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(laptop.tries()).toBe(1);
});

it("sends it also when there was no room to save it", async () => {
  const laptop = makeLaptop({ hasRoom: false });
  laptop.type("Clean up the disk");
  laptop.enter();
  await laptop.connect();
  expect(laptop.received()).toEqual(["Clean up the disk"]);
});

it("sends nothing that was changed, taken back, or taken back in another window", async () => {
  const laptop = makeLaptop();
  laptop.type("Delete everything");
  laptop.enter();
  laptop.type("Delete everything in build/");
  laptop.type("Delete everything");
  await laptop.connect();
  expect(laptop.isHeld()).toBe(false);

  laptop.disconnect();
  laptop.enter();
  laptop.escape();
  await laptop.connect();

  laptop.disconnect();
  laptop.enter();
  laptop.open(laptop.field()).escape();
  await laptop.connect();
  expect(laptop.received()).toEqual([]);
  expect(laptop.field()).toBe("Delete everything");
  expect(laptop.isHeld()).toBe(false);

  // What another window sent in the same thread is another message.
  laptop.disconnect();
  laptop.enter();
  const other = laptop.open(laptop.field());
  other.type("Delete nothing");
  other.enter();
  laptop.type("");
  await laptop.connect();
  other.look();
  await vi.advanceTimersByTimeAsync(0);
  expect(laptop.received()).toEqual(["Delete nothing"]);
});

it("sends nothing that was changed or taken back while its pictures were uploaded", async () => {
  const laptop = makeLaptop();
  for (const changeOfMind of [
    () => laptop.type("See the picture"),
    () => laptop.escape(),
    () => laptop.open(laptop.field()).escape(),
  ]) {
    const uploaded = Promise.withResolvers<void>();
    laptop.uploadsUntil(uploaded.promise);
    laptop.disconnect();
    laptop.type("Fix what the picture shows");
    laptop.enter();
    await laptop.connect();
    changeOfMind();
    uploaded.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(laptop.isHeld()).toBe(false);
  }
  expect(laptop.received()).toEqual([]);
  expect(laptop.notices).toEqual([]);
});

it("tries again under the same id when the answer got lost", async () => {
  const laptop = makeLaptop();
  laptop.type("Commit it");
  laptop.enter();
  laptop.machineAnswers(() => Promise.reject(new Error("The picture is not ready.")));
  await laptop.connect();
  laptop.machineAnswers(() => LOST);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(laptop.tries()).toBe(3);

  // A new connection has five tries of its own, and breaks at the last one.
  laptop.disconnect();
  await laptop.connect();
  expect(laptop.tries()).toBe(4);
  laptop.machineAnswers(() => {
    if (laptop.tries() === 8) laptop.disconnect();
    return LOST;
  });
  await vi.advanceTimersByTimeAsync(HOUR_MS);
  expect(laptop.tries()).toBe(8);

  laptop.machineAnswers(() => "sent");
  await laptop.connect();
  expect(laptop.received()).toEqual(["Commit it"]);
  expect(laptop.field()).toBe("");
  expect(laptop.notices).toEqual([]);
});

it("tells a refusal from a broken connection", () => {
  const isFinal = (cause: Cause.Cause<unknown>) => {
    const result = notSent({ cause });
    return typeof result === "object" && result.isFinal;
  };
  expect(isFinal(Cause.interrupt())).toBe(false);
  expect(isFinal(Cause.fail({ _tag: "ConnectionTransientError", message: "No answer." }))).toBe(
    false,
  );
  expect(isFinal(Cause.fail({ _tag: "OrchestrationDispatchCommandError", message: "No." }))).toBe(
    true,
  );
});

it("keeps the text and gives the reason when it cannot be sent", async () => {
  const laptop = makeLaptop();
  laptop.type("Go on");
  laptop.enter();
  laptop.machineAnswers(() => ({ reason: "The thread is archived.", isFinal: true }));
  await laptop.connect();
  expect(laptop.tries()).toBe(1);

  laptop.machineAnswers(() => LOST);
  laptop.enter();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(laptop.tries()).toBe(6);

  laptop.disconnect();
  laptop.enter();
  await vi.advanceTimersByTimeAsync(24 * HOUR_MS);
  expect(laptop.notices).toEqual([
    "The thread is archived.",
    "The connection broke.",
    "It waited for a day. Read it again before you send it.",
  ]);
  expect(laptop.field()).toBe("Go on");
  expect(laptop.isHeld()).toBe(false);

  // The app could not save all of it, a big picture for example.
  laptop.enter();
  laptop.restart("Go");
  laptop.restart();
  await laptop.connect();
  expect(laptop.isHeld()).toBe(false);
  expect(laptop.notices).toHaveLength(4);
  expect(laptop.tries()).toBe(6);
});

it("asks before it sends into a thread that has moved on", async () => {
  const laptop = makeLaptop();
  laptop.type("Yes, do that");
  laptop.enter();
  await vi.advanceTimersByTimeAsync(HOUR_MS);
  laptop.phoneSends();
  await laptop.connect();
  expect(laptop.received()).toEqual([]);
  expect(laptop.notices).toEqual([
    "The thread got another message meanwhile. Read yours again before you send it.",
  ]);
  expect(laptop.field()).toBe("Yes, do that");

  const uploaded = Promise.withResolvers<void>();
  laptop.uploadsUntil(uploaded.promise);
  laptop.enter();
  await vi.advanceTimersByTimeAsync(1_000);
  laptop.phoneSends();
  uploaded.resolve();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(laptop.received()).toEqual([]);
  expect(laptop.notices).toHaveLength(2);

  // The newest message can be this one, when the answer to it was lost.
  for (const isRestarted of [false, true]) {
    laptop.disconnect();
    laptop.type(`Yes, do that. ${isRestarted}`);
    laptop.enter();
    await vi.advanceTimersByTimeAsync(1_000);
    laptop.machineAnswers(() => {
      laptop.disconnect();
      return { reason: "The connection broke in the middle of an answer.", isFinal: true };
    });
    await laptop.connect();
    expect(laptop.isHeld()).toBe(true);
    if (isRestarted) laptop.restart();
    laptop.machineAnswers(() => "sent");
    await laptop.connect();
    expect(laptop.field()).toBe("");
  }
  expect(laptop.received()).toEqual(["Yes, do that. false", "Yes, do that. true"]);
  expect(laptop.notices).toHaveLength(2);
});

it("waits for the message before it, and leaves what is typed while it is on its way", async () => {
  const laptop = makeLaptop();
  laptop.type("And then push");
  laptop.enter();
  laptop.machineAnswers(() => "busy");
  await laptop.connect();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(laptop.isHeld()).toBe(true);

  const { promise, resolve } = Promise.withResolvers<HeldMessageResult>();
  laptop.machineAnswers(() => promise);
  await vi.advanceTimersByTimeAsync(1_000);
  const tries = laptop.tries();
  await laptop.connect();
  expect(laptop.tries()).toBe(tries);
  laptop.type("And then push. Also tag it");
  resolve("sent");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(laptop.isHeld()).toBe(false);
  expect(laptop.received()).toEqual(["And then push"]);
  expect(laptop.field()).toBe("And then push. Also tag it");

  const refused = Promise.withResolvers<HeldMessageResult>();
  laptop.machineAnswers(() => refused.promise);
  laptop.enter();
  await vi.advanceTimersByTimeAsync(0);
  laptop.escape();
  refused.resolve({ reason: "The thread is archived.", isFinal: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(laptop.notices).toEqual([]);
});
