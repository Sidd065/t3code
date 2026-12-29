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
  let writes = 0;
  return {
    kind,
    text: () => text.text,
    writes: () => writes,
    write: (input: ForkTextWriteInput): ForkText => {
      writes += 1;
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
  let line: object | undefined;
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
        const usedLine = line;
        await callsLeave;
        const answer = usedLine ? server.write(input) : null;
        await answersAreIn;
        return usedLine === line ? answer : null;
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
    pause: () => app.sync.flush(),
    holdAnswers: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      answersAreIn = promise;
      return resolve;
    },
    offline: () => {
      hangUp?.();
      line = undefined;
    },
    online: () => {
      const { sync } = app;
      line = {};
      hangUp = server.connect(sync.since(environmentId), (texts) =>
        sync.heard(environmentId, texts),
      );
      return device;
    },
    /** The message in the field goes out by itself once the machine is back. */
    hold: () => app.sync.setHeld([thread]),
    letGo: () => app.sync.setHeld([]),
    restart: () => {
      device.offline();
      app.stop();
      app = start();
      return device.online();
    },
    kill: () => {
      const savedBefore = saved;
      app.stop();
      saved = savedBefore;
      return device.restart();
    },
    removeMachine: async () => {
      isRemoved = true;
      put("");
      await moment();
      device.offline();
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
  const { server, laptop, phone } = make();
  phone.type("typing");
  await moment(100);
  laptop.type("from the laptop");
  laptop.pause();
  await moment(200);
  expect([phone.text(), server.text()]).toEqual(["typing", "from the laptop"]);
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

  // The server refuses the later one at first. The pause before the next try is no typing.
  for (const last of [undefined, "typed in the pause"]) {
    phone.offline();
    phone.type("typed first");
    await moment();
    const letCallsLeave = laptop.holdCalls();
    laptop.type(`typed before ${last}`);
    await moment(700);
    phone.online();
    await moment(50);
    if (last !== undefined) phone.type(last);
    await moment(50);
    letCallsLeave();
    await moment();
    expect([laptop.text(), phone.text()]).toEqual(Array(2).fill(last ?? "typed before undefined"));
  }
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
  phone.kill();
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

it("empties a field only of the text that stood in it", async () => {
  const { laptop, phone } = make();
  phone.type("begun");
  await moment();
  laptop.offline();
  phone.type("begun, and more");
  await moment();
  laptop.type("");
  await moment();
  laptop.online();
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(Array(2).fill("begun, and more"));
});

it("knows its own text again when the answer to it was lost", async () => {
  const { server, laptop, phone } = make();
  for (const isRestarted of [false, true]) {
    const letCallsLeave = laptop.holdCalls();
    laptop.type("half of");
    await moment();
    laptop.offline();
    letCallsLeave();
    await moment();
    expect(phone.text()).toBe("half of");
    laptop.type("half of the message");
    await moment();
    // It was sent, or goes out in a moment.
    laptop.type("");
    await moment();
    if (isRestarted) laptop.restart();
    else laptop.online();
    await moment();
    expect([laptop.text(), phone.text(), server.text()]).toEqual(["", "", ""]);
  }
  // This one did not even arrive, so later it can be another device's.
  phone.type("shared");
  await moment();
  laptop.offline();
  laptop.type("shared, and more");
  await moment();
  laptop.type("shared");
  laptop.online();
  await moment();
  phone.type("shared, and more");
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(Array(2).fill("shared, and more"));
  const writes = server.writes();
  await moment(60_000);
  expect(server.writes()).toBe(writes);
});

it("gives the field to another device's text once the message in it is out", async () => {
  const { server, laptop, phone } = make();
  const holdAtMachineAway = async (writeOnPhone: () => void) => {
    laptop.offline();
    laptop.type("sent on the laptop");
    await moment();
    laptop.hold();
    writeOnPhone();
    await moment();
    laptop.online();
    await moment();
  };
  await holdAtMachineAway(() => {});
  expect(server.text()).toBe("");
  laptop.letGo();
  await moment();
  expect(phone.text()).toBe("sent on the laptop");

  await holdAtMachineAway(() => phone.type("begun on the phone"));
  expect([laptop.text(), server.text()]).toEqual(["sent on the laptop", "begun on the phone"]);
  laptop.letGo();
  laptop.type("");
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(Array(2).fill("begun on the phone"));

  // It could not go out after all. None of the two texts is lost, also not after a restart.
  await holdAtMachineAway(() => phone.type("begun again"));
  laptop.letGo();
  await moment();
  laptop.restart();
  phone.type("begun again, and more");
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(["sent on the laptop", "begun again, and more"]);
  laptop.type("");
  await moment();
  expect([laptop.text(), phone.text()]).toEqual(Array(2).fill("begun again, and more"));

  // What stood in both fields was sent there, and does not go out twice.
  laptop.offline();
  laptop.hold();
  phone.type("");
  await moment();
  laptop.online();
  await moment();
  expect([laptop.text(), server.text()]).toEqual(["", ""]);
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

  const letLateOnesIn = phone.holdAnswers();
  phone.type("third");
  await moment();
  laptop.type("");
  await moment();
  letLateOnesIn();
  await moment();
  phone.restart();
  expect([phone.text(), server.text()]).toEqual(["", ""]);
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
  await laptop.removeMachine();
  laptop.online();
  await moment();
  expect([laptop.text(), phone.text(), server.text()]).toEqual(Array(3).fill("still wanted"));
});
