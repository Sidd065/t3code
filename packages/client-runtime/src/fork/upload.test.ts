import type { ForkUploadState } from "@t3tools/contracts/fork/files";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { type FileToSend, sendFiles, type UploadProgress } from "./upload.ts";

const KB = 1024;
const fileOf = (path: string, size: number): FileToSend => ({
  path,
  size,
  read: (start, end) => Promise.resolve(new Uint8Array(end - start)),
});

/**
 * Takes pieces as `ForkUploads` does. `faults` is what goes wrong with each request in turn: it does
 * not arrive, only its answer gets lost, the machine was restarted before it, a firewall stops it, or
 * the machine takes nothing of it.
 */
function makeMachine(
  faults: ReadonlyArray<"request" | "answer" | "restart" | "blocked" | "ignored" | undefined> = [],
) {
  const uploads = new Map<string, { readonly size: number; state: ForkUploadState }>();
  const pieces: Array<number> = [];
  let [requests, ids, isConnected] = [0, 0, true];
  const start = ({ size }: FileToSend) => {
    const id = `id${++ids}`;
    uploads.set(id, { size, state: { received: 0 } });
    return { id };
  };
  const fetch = async (address: string, { body }: { readonly body?: unknown }) => {
    const { pathname, searchParams } = new URL(address);
    const fault = faults[requests++];
    if (fault === "request") throw new TypeError("Failed to fetch");
    if (fault === "restart") uploads.clear();
    if (fault === "blocked") return { status: 403, json: () => Promise.resolve(null) };
    const upload = uploads.get(pathname.split("/").at(-1) ?? "");
    if (upload === undefined) return { status: 410, json: () => Promise.resolve(null) };
    if (body instanceof Uint8Array && fault !== "ignored") {
      expect(Number(searchParams.get("offset"))).toBe(upload.state.received);
      pieces.push(body.length / KB);
      const received = upload.state.received + body.length;
      upload.state = { received, ...(received === upload.size ? { path: "here" } : {}) };
    }
    if (fault === "answer") throw new TypeError("Failed to fetch");
    const { state } = upload;
    return { status: 200, json: () => Promise.resolve(state) };
  };
  return {
    pieces,
    disconnect: () => {
      isConnected = false;
    },
    send: Effect.fnUntraced(function* (...files: ReadonlyArray<FileToSend>) {
      const told: Array<UploadProgress> = [];
      const running = yield* Effect.forkChild(
        sendFiles({
          target: { address: () => (isConnected ? "https://machine.example" : null), fetch },
          uploads: files.map((file) => ({ ...start(file), file })),
          startAgain: (file) => Effect.succeed(start(file)),
          onProgress: (progress) => told.push(progress),
        }),
      );
      yield* TestClock.adjust("11 minutes");
      return { ...(yield* Fiber.join(running)), told };
    }),
  };
}

it.effect("sends larger pieces while the line is quick, and an empty file too", () =>
  Effect.gen(function* () {
    const machine = makeMachine();
    const { done, failed } = yield* machine.send(fileOf("a", 2_000 * KB), fileOf("empty", 0));
    expect([done, failed]).toEqual([["here", "here"], []]);
    expect(machine.pieces).toEqual([256, 0, 512, 1024, 208]);
  }),
);

it.effect("continues where a broken connection left it", () =>
  Effect.gen(function* () {
    const machine = makeMachine([undefined, "answer", "request", "request"]);
    const { failed, told } = yield* machine.send(fileOf("a", 1_100 * KB));
    expect(failed).toEqual([]);
    // Nothing goes twice, and after the break the pieces are small again.
    expect(machine.pieces).toEqual([256, 512, 256, 76]);
    expect(told.map(({ isBroken }) => isBroken)).toEqual([false, true, false]);

    // It never gives up while each try brings something, and otherwise soon.
    const some = makeMachine(
      Array.from({ length: 24 }, (_, at) => (at % 2 ? undefined : "answer")),
    );
    expect((yield* some.send(fileOf("a", 3_000 * KB))).failed).toEqual([]);
    const nothing = makeMachine(Array.from({ length: 60 }, () => "ignored"));
    expect((yield* nothing.send(fileOf("a", KB))).done).toEqual([]);
  }),
);

it.effect("starts a file once more that a restarted machine forgot", () =>
  Effect.gen(function* () {
    const once = makeMachine([undefined, "restart"]);
    expect((yield* once.send(fileOf("a", 300 * KB))).done).toEqual(["here"]);
    expect(once.pieces).toEqual([256, 256, 44]);
    const again = makeMachine([undefined, "restart", "restart"]);
    expect((yield* again.send(fileOf("a", 300 * KB))).failed).toEqual([
      { path: "a", message: "The machine forgot the upload. Try it again." },
    ]);
  }),
);

it.effect("gives up without a connection, and says of each file what happened", () =>
  Effect.gen(function* () {
    const machine = makeMachine(["blocked"]);
    const moved = { ...fileOf("b", KB), read: () => Promise.reject(new Error("moved")) };
    const shorter = { ...fileOf("c", KB), read: () => Promise.resolve(new Uint8Array(1)) };
    expect(
      yield* machine.send(fileOf("a", KB), moved, shorter, fileOf("d", 300 * KB)),
    ).toMatchObject({
      done: ["here"],
      failed: [
        { path: "a", message: "“a” was blocked on the way to the machine (HTTP 403)." },
        { path: "b", message: "“b” cannot be read on this device." },
        { path: "c", message: "“c” cannot be read on this device." },
      ],
    });
    machine.disconnect();
    const files = ["a", "b", "c", "d", "e"].map((path) => fileOf(path, KB));
    const { done, failed } = yield* machine.send(...files);
    expect(done).toEqual([]);
    expect(failed).toEqual(
      files.map(({ path }) => ({
        path,
        message: "The connection broke, and the upload could not continue.",
      })),
    );
  }),
);
