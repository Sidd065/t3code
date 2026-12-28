// oxlint-disable effecttsgo/node-builtin-import -- Bytes are written at a position of a file that stays between requests.
/**
 * Files that a person sends to this machine. They come in pieces, so a connection that breaks costs
 * nothing that has arrived, and a tunnel with a limit for one request still takes large files.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  ForkUploadsStartInput,
  ForkUploadsStartResult,
  ForkUploadState,
} from "@t3tools/contracts/fork/files";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as Base64Url from "effect/encoding/Base64Url";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkFiles from "./ForkFiles.ts";

/** An upload that nobody continued for so long is over. */
const IDLE_MS = 60 * 60_000;
/** What an upload leaves free on the disk. */
const RESERVE_BYTES = 200 * 1024 * 1024;

export class ForkUploadRoomError extends Schema.TaggedError<ForkUploadRoomError>()(
  "ForkUploadRoomError",
  { neededBytes: Schema.Number, freeBytes: Schema.Number },
) {
  override get message(): string {
    const [needed, free] = [this.neededBytes, this.freeBytes].map(formatBytes);
    return `There is not enough room on this machine: ${needed} needed, ${free} free.`;
  }
}

export class ForkUploads extends Context.Service<
  ForkUploads,
  {
    readonly start: (
      input: ForkUploadsStartInput,
    ) => Effect.Effect<ForkUploadsStartResult, ForkFiles.ForkFileError | ForkUploadRoomError>;
    readonly cancel: (ids: ReadonlyArray<string>) => Effect.Effect<void>;
    /** How far it is. Null: nobody knows this upload any more. */
    readonly state: (id: string) => Effect.Effect<ForkUploadState | null>;
    /** Adds the bytes from `offset` on. What came before a break counts. */
    readonly receive: (
      id: string,
      offset: number,
      bytes: Stream.Stream<Uint8Array, unknown>,
    ) => Effect.Effect<ForkUploadState | null>;
  }
>()("t3/fork/ForkUploads") {}

interface Upload {
  readonly cwd: string;
  readonly path: string;
  readonly size: number;
  readonly ifTaken: ForkUploadsStartInput["ifTaken"];
  readonly part: string;
  received: number;
  lastAt: number;
  /** The last answer, kept for a client that did not get it. */
  end: ForkUploadState | null;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const files = yield* ForkFiles.ForkFiles;
  const random = yield* SecureRandom.SecureRandom;
  const folder = NodePath.join(config.stateDir, "fork-uploads");
  const uploads = new Map<string, Upload>();
  const ending = yield* KeyedLock.make<string>();

  const end = Effect.fnUntraced(function* (upload: Upload, answer: ForkUploadState) {
    upload.end = answer;
    yield* Effect.promise(() => NodeFSP.rm(upload.part, { force: true }));
    return answer;
  });

  const checkRoom = Effect.fnUntraced(function* (neededBytes: number) {
    const freeBytes = yield* Effect.promise(() =>
      NodeFSP.statfs(folder).then(
        ({ bavail, bsize }) => bavail * bsize,
        () => Infinity,
      ),
    );
    const promised = [...uploads.values()].reduce(
      (sum, { end, received, size }) => sum + (end === null ? size - received : 0),
      0,
    );
    if (neededBytes + promised + RESERVE_BYTES > freeBytes) {
      return yield* new ForkUploadRoomError({ neededBytes, freeBytes });
    }
  });

  const start: ForkUploads["Service"]["start"] = Effect.fn("ForkUploads.start")(function* (input) {
    const taken = yield* files.taken(
      input.cwd,
      input.files.map(({ path }) => path),
    );
    const isTaken = new Set(input.ifTaken === "ask" ? taken : []);
    const free = input.files.filter(({ path }) => !isTaken.has(path));
    yield* Effect.promise(() => NodeFSP.mkdir(folder, { recursive: true }));
    yield* checkRoom(free.reduce((sum, { size }) => sum + size, 0));
    const lastAt = yield* Clock.currentTimeMillis;
    const started: Array<{ path: string; id: string }> = [];
    for (const { path, size } of free) {
      const id = Base64Url.encode(yield* random.randomBytes(32));
      const part = NodePath.join(folder, yield* random.uuidV4());
      const { cwd, ifTaken } = input;
      uploads.set(id, { cwd, path, size, ifTaken, part, received: 0, lastAt, end: null });
      yield* ForkFiles.onDisk(path, () => NodeFSP.writeFile(part, "", { mode: 0o666 }));
      started.push({ path, id });
    }
    return { uploads: started, taken: [...isTaken] };
  });

  const writeAt = async (handle: NodeFSP.FileHandle, bytes: Uint8Array, position: number) => {
    for (let done = 0; done < bytes.length;) {
      const left = bytes.length - done;
      done += (await handle.write(bytes, done, left, position + done)).bytesWritten;
    }
  };
  /** Writes until the piece, the connection or the upload is over. */
  const write = Effect.fnUntraced(function* (
    upload: Upload,
    offset: number,
    bytes: Stream.Stream<Uint8Array, unknown>,
  ) {
    let position = offset;
    yield* Effect.acquireUseRelease(
      ForkFiles.onDisk(upload.path, () => NodeFSP.open(upload.part, "r+")),
      (handle) =>
        bytes.pipe(
          Stream.catchCause(() => Stream.empty),
          Stream.takeWhile(
            (piece) => upload.end === null && position + piece.length <= upload.size,
          ),
          Stream.runForEach((piece) =>
            Effect.gen(function* () {
              yield* ForkFiles.onDisk(upload.path, () => writeAt(handle, piece, position));
              position += piece.length;
              upload.received = Math.max(upload.received, position);
              upload.lastAt = yield* Clock.currentTimeMillis;
            }),
          ),
        ),
      (handle) => Effect.promise(() => handle.close()),
    );
  });

  /** A connection that breaks now must not separate the file from the answer that it is there. */
  const finish = (id: string, upload: Upload) =>
    ending
      .withLock(
        id,
        Effect.suspend(() =>
          upload.end !== null
            ? Effect.succeed(upload.end)
            : files.put(upload).pipe(
                Effect.match({
                  onSuccess: ({ path }) => ({ received: upload.size, path }),
                  onFailure: ({ message }) => ({ received: upload.size, refused: message }),
                }),
                Effect.flatMap((answer) => end(upload, answer)),
              ),
        ),
      )
      .pipe(Effect.uninterruptible);

  const receive: ForkUploads["Service"]["receive"] = Effect.fn("ForkUploads.receive")(
    function* (id, offset, bytes) {
      const upload = uploads.get(id);
      if (upload === undefined) return null;
      // Bytes that came already are the same ones again, but none may be left out.
      if (upload.end === null && offset <= upload.received) {
        const failure = yield* Effect.flip(write(upload, offset, bytes)).pipe(Effect.option);
        if (Option.isSome(failure)) {
          const { message } = failure.value;
          return yield* end(upload, { received: upload.received, refused: message });
        }
      }
      if (upload.end === null && upload.received < upload.size) {
        return { received: upload.received };
      }
      return yield* finish(id, upload);
    },
  );

  const cancel = Effect.fn("ForkUploads.cancel")(function* (ids: ReadonlyArray<string>) {
    for (const id of ids) {
      const upload = uploads.get(id);
      if (upload === undefined) continue;
      uploads.delete(id);
      yield* end(upload, { received: upload.received, refused: "The upload was cancelled." });
    }
  });

  const state = Effect.fn("ForkUploads.state")(function* (id: string) {
    const upload = yield* Effect.sync(() => uploads.get(id));
    return upload === undefined ? null : (upload.end ?? { received: upload.received });
  });

  /** Also what an earlier run of the server left behind. */
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const idle = [...uploads].filter(([, { lastAt }]) => now - lastAt > IDLE_MS);
    yield* cancel(idle.map(([id]) => id));
    const present = yield* Effect.promise(() => NodeFSP.readdir(folder).catch(() => []));
    const known = new Set([...uploads.values()].map(({ part }) => NodePath.basename(part)));
    for (const name of present.filter((file) => !known.has(file))) {
      yield* Effect.promise(() => NodeFSP.rm(NodePath.join(folder, name), { force: true }));
    }
  });
  yield* forkParked(
    Stream.runForEach(Stream.tick("10 minutes"), () => Effect.ignoreCause(sweep, { log: true })),
  );

  return ForkUploads.of({
    start,
    cancel,
    state,
    receive,
  });
});

export const layer = Layer.effect(ForkUploads, make);
