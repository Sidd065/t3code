import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkText, ForkTextKind, ForkTextWriteInput } from "@t3tools/contracts/fork/texts";
import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "../environment/scoped.ts";
import { createTextSync, type SavedTexts } from "./textSync.ts";

const environmentId = EnvironmentId.make("machine");
const thread = { environmentId, threadId: ThreadId.make("thread") };
const KEY = scopedThreadKey(thread);

/** Keeps texts as `ForkTexts` does. */
function makeServer(kind: ForkTextKind) {
  let text: ForkText = { threadId: thread.threadId, kind, text: "", at: null };
  const devices = new Set<(texts: ReadonlyArray<ForkText>) => void>();
  return {
    kind,
    text: () => text.text,
    write: (input: ForkTextWriteInput): ForkText => {
      if (text.text === input.text || (text.text !== "" && text.at !== input.over)) return text;
      const now = vi.getMockedSystemTime()?.getTime() ?? 0;
      const time = Math.max(now, (Date.parse(text.at ?? "") || 0) + 1);
      const at = DateTime.formatIso(DateTime.makeUnsafe(time));
      text = { ...text, text: input.text, at, typedAt: input.typedAt ?? at };
      for (const tell of devices) tell([text]);
      return text;
    },
    connect: (since: string | null, tell: (texts: ReadonlyArray<ForkText>) => void) => {
      devices.add(tell);
      tell(text.at !== null && (since === null ? text.text !== "" : text.at > since) ? [text] : []);
      return () => devices.delete(tell);
    },
  };
}

/** An app on a device, with what it keeps over a restart. */
function makeDevice(server: ReturnType<typeof makeServer>) {
  const drafts = new Map<string, string>();
  let notes: ReadonlyMap<string, string> = new Map();
  let callsLeave = Promise.resolve();
  let answersAreIn = Promise.resolve();
  let changed: ((ref: typeof thread) => void) | undefined;
  let saved: SavedTexts | null = null;
  let isRemoved = false;
  let hangUp: (() => unknown) | undefined;
  const put = (text: string) => {
    if ((drafts.get(KEY) ?? "") === text) return;
    if (text === "") drafts.delete(KEY);
    else drafts.set(KEY, text);
    changed?.(thread);
  };
  const start = () => {
    const sync = createTextSync({
      unsent: {
        threads: () => (drafts.has(KEY) ? [thread] : []),
        read: () => drafts.get(KEY) ?? "",
        show: (_thread, text) => put(text),
        subscribe: (listener) => {
          changed = listener;
          return () => (changed = undefined);
        },
      },
      write: async (_environmentId, input) => {
        const isOnline = hangUp !== undefined;
        await callsLeave;
        const answer = isOnline ? server.write(input) : null;
        await answersAreIn;
        return answer;
      },
      isRemoved: () => isRemoved,
      onNotes: (present) => (notes = present),
    });
    return { sync, stop: sync.start({ saved, save: (texts) => (saved = texts) }) };
  };
  let app = start();
  const device = {
    type: (text: string) => (server.kind === "unsent" ? put(text) : app.sync.setNote(thread, text)),
    text: () => (server.kind === "unsent" ? drafts : notes).get(KEY) ?? "",
    holdCalls: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      callsLeave = promise;
      return resolve;
    },
    holdAnswers: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      answersAreIn = promise;
      return resolve;
    },
    offline: () => {
      hangUp?.();
      hangUp = undefined;
    },
    online: () => {
      const { sync } = app;
      hangUp = () => {};
      hangUp = server.connect(sync.since(environmentId), (texts) =>
        sync.heard(environmentId, texts),
      );
      return device;
    },
    restart: () => {
      device.offline();
      app.stop();
      app = start();
      return device.online();
    },
    removeMachine: () => {
      device.offline();
      isRemoved = true;
      put("");
      app.sync.forget(environmentId);
      isRemoved = false;
    },
  };
  return device;
}

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-27T12:00:00.000Z") }));
afterEach(() => vi.useRealTimers());
const moment = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);

function make(kind: ForkTextKind = "unsent") {
  const server = makeServer(kind);
  return {
    server,
    laptop: makeDevice(server).online(),
    phone: makeDevice(server).online(),
  };
}

it("goes on with a message on another device, and is gone everywhere once it is sent", async () => {
  const { server, laptop, phone } = make();
  laptop.type("begun on the laptop");
  await moment();
  phone.type(`${phone.text()}, finished on the phone`);
  await moment();
  expect(laptop.text()).toBe("begun on the laptop, finished on the phone");
  phone.type("");
  await moment(0);
  expect([laptop.text(), server.text()]).toEqual(["", ""]);
});

it("never replaces what is being typed", async () => {
  const { laptop, phone } = make();
  laptop.type("from the laptop");
  await moment(500);
  phone.type("typing");
  await moment(200);
  expect(phone.text()).toBe("typing");
  phone.type("typing on");
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["typing on", "typing on"]);
});

it("keeps the later text of two that were written out of touch", async () => {
  const { laptop, phone } = make();
  laptop.offline();
  laptop.type("earlier");
  await moment();
  phone.type("later");
  await moment();
  laptop.online();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["later", "later"]);

  laptop.offline();
  phone.type("older");
  await moment();
  laptop.type("newer");
  await moment();
  laptop.online();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["newer", "newer"]);
});

it("keeps the later text also when the machine was away from both devices", async () => {
  const { laptop, phone } = make();
  const writeOutOfTouch = async (first: string, last: string) => {
    laptop.offline();
    phone.offline();
    laptop.type(first);
    await moment();
    phone.type(last);
    await moment();
  };
  await writeOutOfTouch("typed first", "typed last");
  laptop.online();
  await moment();
  phone.online();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["typed last", "typed last"]);

  await writeOutOfTouch("again first", "again last");
  const letCallsLeave = laptop.holdCalls();
  laptop.online();
  phone.online();
  await moment();
  letCallsLeave();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["again last", "again last"]);
  phone.type("");
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["", ""]);

  phone.type("shared");
  await moment();
  await writeOutOfTouch("shared", "shared, and more");
  laptop.type("");
  await moment();
  phone.online();
  await moment();
  laptop.online();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["shared, and more", "shared, and more"]);
});

it("brings back no sent message, and drops none that was not sent", async () => {
  const { laptop, phone } = make();
  phone.type("done");
  await moment();
  laptop.offline();
  phone.type("");
  await moment();
  laptop.restart();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["", ""]);

  phone.type("shared");
  await moment();
  laptop.offline();
  laptop.type("shared, and more");
  await moment();
  phone.type("");
  await moment();
  laptop.restart();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["shared, and more", "shared, and more"]);
});

it("is not misled by an answer that comes after newer news", async () => {
  const { server, laptop, phone } = make();
  laptop.type("first");
  await moment();
  const letAnswersIn = phone.holdAnswers();
  phone.type("");
  await moment();
  laptop.type("second");
  await moment();
  expect(phone.text()).toBe("second");
  phone.type("");
  letAnswersIn();
  await moment();
  expect([laptop.text(), server.text()]).toEqual(["", ""]);
});

it("does the same with notes", async () => {
  const { server, laptop, phone } = make("note");
  laptop.type("- [ ] call back");
  await moment();
  phone.restart();
  expect(phone.text()).toBe("- [ ] call back");
  phone.type("");
  await moment();
  expect([laptop.text(), server.text()]).toEqual(["", ""]);
});

it("gets the texts of a machine that was removed and added again", async () => {
  const { server, laptop, phone } = make();
  phone.type("still wanted");
  await moment();
  laptop.removeMachine();
  await moment();
  laptop.online();
  await moment();
  expect([laptop.text(), phone.text(), server.text()]).toEqual(Array(3).fill("still wanted"));
});
