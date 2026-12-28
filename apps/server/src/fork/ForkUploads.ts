// oxlint-disable effecttsgo/node-builtin-import -- Bytes are written at a position of a file that stays between requests.
/**
 * Files that a person sends to this machine. They come in pieces, so a connection that breaks costs
 * nothing that has arrived, and a tunnel with a limit for one request still takes large files.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  ForkUploadsStartInput,
  type ForkUploadsStartResult,
  ForkUploadState,
} from "@t3tools/contracts/fork/files";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as Base64Url from "effect/encoding/Base64Url";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkFiles from "./ForkFiles.ts";

/** Files that nobody continued for so long are over. */
const IDLE_MS = 60 * 60_000;
/** Where room is short they are over sooner. An app that still wants them starts them again. */
const SILENT_MS = 60_000;
/** What an upload leaves free on the disk. A small file leaves as much as it takes. */
const RESERVE_BYTES = 200 * 1024 * 1024;
/** Copying to another disk can take longer than an app waits for an answer. */
const ANSWERS_AFTER = "20 seconds";

export class ForkUploadRoomError extends Schema.TaggedError<ForkUploadRoomError>()(
  "ForkUploadRoomError",
  { neededBytes: Schema.Number, roomBytes: Schema.Number },
) {
  override get message(): string {
    const [needed, room] = [this.neededBytes, this.roomBytes].map(formatBytes);
    return `The upload needs ${needed}, and this machine has room for ${room}.`;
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

/** An upload as it is handed on to the server that starts after this one. */
const Saved = Schema.Struct({
  id: Schema.String,
  cwd: Schema.String,
  path: Schema.String,
  size: Schema.Number,
  ifTaken: ForkUploadsStartInput.fields.ifTaken,
  part: Schema.String,
  /** Once it is over the last answer, for an app that did not get it. */
  state: Schema.mutableKey(ForkUploadState),
});
const AllSaved = Schema.fromJsonString(Schema.Array(Saved));
const decode = Schema.decodeUnknownEffect(AllSaved);
const encode = Schema.encodeEffect(AllSaved);

/** Files that started together wait for each other, so news of one is news of all. */
type Group = { lastAt: number };
type Upload = typeof Saved.Type & { readonly group: Group };

const isOver = ({ state }: Upload) => state.path !== undefined || state.refused !== undefined;
const freeBytesOf = (place: string) =>
  NodeFSP.statfs(place).then(
    ({ bavail, bsize }) => bavail * bsize,
    () => Infinity,
  );

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const files = yield* ForkFiles.ForkFiles;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const folder = NodePath.join(config.stateDir, "fork-uploads");
  const handedOn = NodePath.join(config.stateDir, "fork-uploads.json");
  const uploads = new Map<string, Upload>();
  const ending = yield* KeyedLock.make<string>();

  // An update restarts the server, and an upload goes on after that.
  const group: Group = { lastAt: yield* Clock.currentTimeMillis };
  yield* Effect.promise(() => NodeFSP.readFile(handedOn, "utf8").catch(() => "[]")).pipe(
    Effect.flatMap(decode),
    Effect.map((all) => all.forEach((one) => uploads.set(one.id, { ...one, group }))),
    Effect.ignore,
  );
  yield* Effect.promise(() => NodeFSP.rm(handedOn, { force: true }));
  yield* Effect.addFinalizer(() =>
    uploads.size === 0
      ? Effect.void
      : encode([...uploads.values()]).pipe(
          // Whoever knows an id can send the file.
          Effect.tap((json) =>
            Effect.promise(() => NodeFSP.writeFile(handedOn, json, { mode: 0o600 })),
          ),
          Effect.ignoreCause({ log: true }),
        ),
  );

  const end = Effect.fnUntraced(function* (upload: Upload, answer: ForkUploadState) {
    upload.state = answer;
    yield* Effect.promise(() => NodeFSP.rm(upload.part, { force: true }));
    return answer;
  });

  const cancel = Effect.fn("ForkUploads.cancel")(function* (ids: ReadonlyArray<string>) {
    for (const id of ids) {
      const upload = uploads.get(id);
      if (upload === undefined) continue;
      uploads.delete(id);
      const { received } = upload.state;
      yield* end(upload, { received, refused: "The upload was cancelled." });
    }
  });

  /** The bytes pass through our own folder, which can be on another disk than the project. */
  const checkRoom = Effect.fnUntraced(function* ({
    cwd,
    files: going,
  }: Pick<ForkUploadsStartInput, "cwd" | "files">) {
    const neededBytes = going.reduce((sum, { size }) => sum + size, 0);
    const reserve = Math.min(RESERVE_BYTES, neededBytes);
    const onTheirWay = () => [...uploads.values()].filter((upload) => !isOver(upload));
    const room = Effect.gen(function* () {
      const free = yield* Effect.forEach([folder, cwd], (place) =>
        Effect.promise(() => freeBytesOf(place)),
      );
      const promised = onTheirWay().reduce(
        (sum, { size, state }) => sum + size - state.received,
        0,
      );
      return Math.max(0, Math.min(...free) - promised - reserve);
    });
    if (neededBytes <= (yield* room)) return;
    const now = yield* Clock.currentTimeMillis;
    const paths = new Set(going.map(({ path }) => path));
    // Somebody who sends the same file once more has given up on the first try.
    const isLeft = (upload: Upload) =>
      now - upload.group.lastAt > SILENT_MS || (upload.cwd === cwd && paths.has(upload.path));
    yield* cancel(
      onTheirWay()
        .filter(isLeft)
        .map(({ id }) => id),
    );
    const roomBytes = yield* room;
    if (neededBytes > roomBytes) return yield* new ForkUploadRoomError({ neededBytes, roomBytes });
  });

  const start: ForkUploads["Service"]["start"] = Effect.fn("ForkUploads.start")(function* (input) {
    const { cwd, ifTaken } = input;
    const paths = input.files.map(({ path }) => path);
    const { refused, taken } = yield* files.survey(cwd, paths, ifTaken);
    const stays = new Set([...taken, ...refused.map(({ path }) => path)]);
    const going = input.files.filter(({ path }) => !stays.has(path));
    yield* Effect.promise(() => NodeFSP.mkdir(folder, { recursive: true }));
    yield* checkRoom({ cwd, files: going });
    const group: Group = { lastAt: yield* Clock.currentTimeMillis };
    const started: Array<{ path: string; id: string }> = [];
    for (const { path, size } of going) {
      const id = Base64Url.encode(yield* random.randomBytes(32));
      const part = NodePath.join(folder, yield* random.uuidV4());
      uploads.set(id, { id, cwd, path, size, ifTaken, part, state: { received: 0 }, group });
      yield* ForkFiles.onDisk(path, () => NodeFSP.writeFile(part, "", { mode: 0o666 }));
      started.push({ path, id });
    }
    return { uploads: started, taken, refused };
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
          Stream.takeWhile((piece) => !isOver(upload) && position + piece.length <= upload.size),
          Stream.runForEach((piece) =>
            Effect.gen(function* () {
              yield* ForkFiles.onDisk(upload.path, () => writeAt(handle, piece, position));
              position += piece.length;
              if (isOver(upload)) return;
              upload.state = { received: Math.max(upload.state.received, position) };
              upload.group.lastAt = yield* Clock.currentTimeMillis;
            }),
          ),
        ),
      (handle) => Effect.promise(() => handle.close()),
    );
  });

  /** A connection that breaks now must not separate the file from the answer that it is there. */
  const finish = (upload: Upload) =>
    ending
      .withLock(
        upload.id,
        Effect.suspend(() =>
          isOver(upload)
            ? Effect.succeed(upload.state)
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
      if (!isOver(upload) && offset <= upload.state.received) {
        const failure = yield* Effect.flip(write(upload, offset, bytes)).pipe(Effect.option);
        // With all bytes there another request is putting the file into its place already.
        if (Option.isSome(failure) && upload.state.received < upload.size) {
          const { received } = upload.state;
          return yield* end(upload, { received, refused: failure.value.message });
        }
      }
      if (isOver(upload) || upload.state.received < upload.size) return upload.state;
      const finishing = yield* Effect.forkIn(finish(upload), scope);
      return yield* Fiber.join(finishing).pipe(
        Effect.timeoutOrElse({
          duration: ANSWERS_AFTER,
          orElse: () => Effect.sync(() => upload.state),
        }),
      );
    },
  );

  const state = Effect.fn("ForkUploads.state")(function* (id: string) {
    return yield* Effect.sync(() => uploads.get(id)?.state ?? null);
  });

  /** Also what a server left behind that stopped without a word. */
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const idle = [...uploads.values()].filter(({ group }) => now - group.lastAt > IDLE_MS);
    yield* cancel(idle.map(({ id }) => id));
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
