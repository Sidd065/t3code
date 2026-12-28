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
  let field = "";
  let isConnected = false;
  let answer: () => HeldMessageResult | Promise<HeldMessageResult> = () => "sent";
  let preparations = Promise.resolve();
  let tries = 0;
  const open = () => {
    let shown: ReadonlyArray<Message> = [];
    const messages = createHeldMessages<Message>({
      storage: {
        all: () => [...kept.values()],
        save: (held) => hasRoom && Boolean(kept.set(held.field, held)),
        remove: (name) => kept.delete(name),
      },
      isUnchanged: ({ text }) => field === text,
      isReady: () => isConnected,
      send: async ({ commandId, text }, isWanted) => {
        await preparations;
        if (!isWanted()) return "busy";
        tries += 1;
        received.set(commandId, text);
        return answer();
      },
      clear: () => (field = ""),
      onNotSent: (_held, reason) => notices.push(reason),
      onChange: (all) => (shown = all),
    });
    return { ...messages, stop: messages.start(), isHeld: () => shown.length > 0 };
  };
  let app = open();
  const laptop = {
    notices,
    open,
    field: () => field,
    isHeld: () => app.isHeld(),
    received: () => [...received.values()],
    tries: () => tries,
    type: (text: string) => {
      field = text;
      app.look();
    },
    enter: () =>
      app.hold({
        field: FIELD,
        environmentId: EnvironmentId.make("machine"),
        commandId: `command-${received.size + kept.size}-${field}`,
        at: vi.getMockedSystemTime()?.valueOf() ?? 0,
        text: field,
      }),
    escape: () => app.release(FIELD),
    connect: async () => {
      isConnected = true;
      app.look();
      await vi.advanceTimersByTimeAsync(0);
    },
    disconnect: () => {
      isConnected = false;
      app.look();
    },
    restart: () => {
      app.stop();
      app = open();
    },
    machineAnswers: (next: typeof answer) => (answer = next),
    uploadsUntil: (done: Promise<void>) => (preparations = done),
  };
  return laptop;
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
  laptop.open().release(FIELD);
  await laptop.connect();
  expect(laptop.received()).toEqual([]);
  expect(laptop.field()).toBe("Delete everything");
  expect(laptop.isHeld()).toBe(false);
});

it("sends nothing that was changed or taken back while its pictures were uploaded", async () => {
  const laptop = makeLaptop();
  for (const changeOfMind of [() => laptop.type("See the picture"), () => laptop.escape()]) {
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
  await vi.advanceTimersByTimeAsync(25 * HOUR_MS);
  await laptop.connect();
  expect(laptop.tries()).toBe(6);
  expect(laptop.notices).toEqual([
    "The thread is archived.",
    "The connection broke.",
    "It waited for more than a day. Read it again before you send it.",
  ]);
  expect(laptop.field()).toBe("Go on");
  expect(laptop.isHeld()).toBe(false);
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
  expect(laptop.notices).toEqual([]);
});
