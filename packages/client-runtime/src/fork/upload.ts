/**
 * Sends files to a machine in pieces. What has arrived stays there when the connection breaks: the
 * machine says how far it is, and the upload continues from that point.
 */
import { FORK_UPLOAD_PATH, ForkUploadState } from "@t3tools/contracts/fork/files";
import { fileBasename } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { resolveAssetUrl } from "../state/assetUrlMinter.ts";

/** So many files go up at the same time. */
const AT_ONCE = 4;
const SMALLEST_PIECE = 256 * 1024;
/** Far below what a tunnel takes in one request, so that the bar still moves. */
const LARGEST_PIECE = 8 * 1024 * 1024;
/** A piece that is there sooner is followed by a larger one. */
const QUICK_MS = 1_000;
const NO_ANSWER_AFTER = "60 seconds";
/** So often in a row nothing of a piece may arrive although the machine answers. */
const BREAKS_MAX = 8;
/** Counts tries and not minutes, because a phone stops its clocks while the app is closed. */
export const UNTIL_IT_ANSWERS = {
  schedule: Schedule.exponential("1 second").pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, Duration.seconds(15))),
    ),
  ),
  // Together about ten minutes.
  times: 43,
  while: ({ reason }: UploadError) => reason === "connection",
};
const TELLS_EVERY_MS = 250;
/** These can pass. A tunnel answers 404 while the server is down, and a smaller piece may be let through. */
const PASSING = [404, 408, 413, 425, 429];

type Bytes = ArrayBuffer | Uint8Array<ArrayBuffer>;

export interface FileToSend {
  /** Where it goes, below the folder of the project. */
  readonly path: string;
  readonly size: number;
  /** The bytes from `start` up to `end`. */
  readonly read: (start: number, end: number) => Promise<Bytes>;
}

export interface UploadTarget {
  /** Null while the machine is not connected. */
  readonly address: () => string | null;
  /** The `fetch` of the app. */
  readonly fetch: (
    url: string,
    init: {
      readonly method: "GET" | "POST";
      readonly body?: Bytes;
      readonly signal: AbortSignal;
    },
  ) => Promise<{ readonly status: number; readonly json: () => Promise<unknown> }>;
}

export interface UploadProgress {
  readonly files: number;
  readonly filesDone: number;
  readonly bytes: number;
  readonly bytesDone: number;
  /** The connection broke, and the upload waits for it. */
  readonly isBroken: boolean;
}

export interface UploadResult {
  /** Where the files are now. */
  readonly done: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<{ readonly path: string; readonly message: string }>;
}

export class UploadError extends Schema.TaggedError<UploadError>()("UploadError", {
  /** Only without a connection the other files get no further either. */
  reason: Schema.Literals(["connection", "read", "blocked"]),
  /** The file that was on its way. */
  what: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    switch (this.reason) {
      case "connection":
        return "The connection broke, and the upload could not continue.";
      case "read":
        return unreadableText(this.what);
      case "blocked":
        return `“${fileBasename(this.what)}” was blocked on the way to the machine (${String(this.cause)}).`;
    }
  }
}

export const unreadableText = (path: string) =>
  `“${fileBasename(path)}” cannot be read on this device.`;

const decode = Schema.decodeUnknownEffect(ForkUploadState);
const isOver = ({ path, refused }: ForkUploadState) => path !== undefined || refused !== undefined;

/** The last answer for one file. Null: the machine does not know this upload any more. */
const sendFile = Effect.fn("fork.sendFile")(function* (
  { address, fetch }: UploadTarget,
  { id, file }: { readonly id: string; readonly file: FileToSend },
  onProgress: (bytesDone: number, isBroken: boolean) => Effect.Effect<void>,
) {
  const problem = (reason: UploadError["reason"], cause: unknown) =>
    new UploadError({ reason, what: file.path, cause });
  const broke = (cause: unknown) => problem("connection", cause);
  /** Sends a piece, or asks how far the machine is. */
  const ask = Effect.fnUntraced(
    function* (piece: { readonly offset: number; readonly body: Bytes } | null) {
      const base = address();
      const path = FORK_UPLOAD_PATH + id + (piece === null ? "" : `?offset=${piece.offset}`);
      const url = base === null ? null : resolveAssetUrl(base, path);
      if (url === null) return yield* broke("The machine is not connected.");
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          piece === null
            ? fetch(url, { method: "GET", signal })
            : fetch(url, { method: "POST", body: piece.body, signal }),
        catch: broke,
      });
      const { status } = response;
      if (status === 410) return null;
      const isBlocked = status >= 400 && status < 500 && !PASSING.includes(status);
      if (isBlocked) return yield* problem("blocked", `HTTP ${status}`);
      if (status !== 200) return yield* broke(`HTTP ${status}`);
      const answer = yield* Effect.tryPromise({ try: () => response.json(), catch: broke });
      return yield* Effect.mapError(decode(answer), broke);
    },
    Effect.timeout(NO_ANSWER_AFTER),
    Effect.catchTags({ TimeoutError: (cause) => broke(cause) }),
  );

  let pieceSize = SMALLEST_PIECE;
  const sendFrom = Effect.fnUntraced(function* (offset: number) {
    const end = Math.min(file.size, offset + pieceSize);
    const body = yield* Effect.tryPromise({
      try: () => file.read(offset, end),
      catch: (cause) => problem("read", cause),
    });
    if (body.byteLength !== end - offset) return yield* problem("read", "It became shorter.");
    const startedAt = yield* Clock.currentTimeMillis;
    const state = yield* ask({ offset, body });
    if (state !== null && !isOver(state) && state.received <= offset && offset < file.size) {
      return yield* broke("Nothing of the piece arrived.");
    }
    const took = (yield* Clock.currentTimeMillis) - startedAt;
    if (took < QUICK_MS) pieceSize = Math.min(LARGEST_PIECE, pieceSize * 2);
    if (took > 4 * QUICK_MS) pieceSize = Math.max(SMALLEST_PIECE, pieceSize / 2);
    return state;
  });

  let bytesDone = 0;
  let breaks = 0;
  while (true) {
    const sent = yield* Effect.result(sendFrom(bytesDone));
    if (Result.isFailure(sent)) {
      breaks += 1;
      if (sent.failure.reason !== "connection" || breaks > BREAKS_MAX) return yield* sent.failure;
      pieceSize = SMALLEST_PIECE;
      yield* onProgress(bytesDone, true);
      yield* Effect.sleep(Duration.seconds(breaks));
    }
    // With all bytes there and no word on what became of them, the machine still copies the file to
    // its place, and an empty piece asks again.
    const state = Result.isSuccess(sent)
      ? sent.success
      : yield* Effect.retry(ask(null), UNTIL_IT_ANSWERS);
    if (state === null || isOver(state)) return state;
    if (state.received > bytesDone) breaks = 0;
    bytesDone = state.received;
    yield* onProgress(bytesDone, false);
  }
});

/** Sends the files, and tells how far it is. Whoever interrupts it stops the upload. */
export const sendFiles = Effect.fn("fork.sendFiles")(function* ({
  target,
  uploads,
  startAgain,
  onProgress,
}: {
  readonly target: UploadTarget;
  readonly uploads: ReadonlyArray<{ readonly id: string; readonly file: FileToSend }>;
  /** For a file whose upload the machine forgot, as after a crash. */
  readonly startAgain: (
    file: FileToSend,
  ) => Effect.Effect<{ readonly id: string } | { readonly refused: string }>;
  readonly onProgress: (progress: UploadProgress) => void;
}) {
  const bytes = uploads.reduce((sum, { file }) => sum + file.size, 0);
  const answers = new Map<FileToSend, Pick<ForkUploadState, "path" | "refused">>();
  const bytesOf = new Map<FileToSend, number>();
  /** The files on their way, and whether they wait for the connection. */
  const waits = new Map<FileToSend, boolean>();
  let told = { at: -TELLS_EVERY_MS, isBroken: false };
  const tell = Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const isBroken = waits.size > 0 && [...waits.values()].every(Boolean);
    if (isBroken === told.isBroken && at - told.at < TELLS_EVERY_MS) return;
    told = { at, isBroken };
    onProgress({
      files: uploads.length,
      filesDone: answers.size,
      bytes,
      bytesDone: [...bytesOf.values()].reduce((sum, part) => sum + part, 0),
      isBroken,
    });
  });

  const sendOne = Effect.fnUntraced(function* (upload: (typeof uploads)[number]) {
    const { file } = upload;
    const track = (bytesDone: number, isBroken: boolean) => {
      bytesOf.set(file, bytesDone);
      waits.set(file, isBroken);
      return tell;
    };
    const state = yield* sendFile(target, upload, track);
    if (state !== null) return state;
    const again = yield* startAgain(file);
    return "refused" in again ? again : yield* sendFile(target, { id: again.id, file }, track);
  });
  const settle = (file: FileToSend, answer: Pick<ForkUploadState, "path" | "refused">) => {
    answers.set(file, answer);
    bytesOf.set(file, file.size);
    waits.delete(file);
    return tell;
  };
  yield* Effect.forEach(
    uploads,
    (upload) =>
      sendOne(upload).pipe(
        Effect.catchIf(
          ({ reason }) => reason !== "connection",
          ({ message }) => Effect.succeed({ refused: message }),
        ),
        Effect.flatMap((state) =>
          settle(upload.file, state ?? { refused: "The machine forgot the upload. Try it again." }),
        ),
      ),
    { concurrency: AT_ONCE, discard: true },
  ).pipe(
    Effect.catch(({ message }) =>
      Effect.sync(() => {
        for (const { file } of uploads) {
          if (!answers.has(file)) answers.set(file, { refused: message });
        }
      }),
    ),
  );
  const done: Array<string> = [];
  const failed: Array<UploadResult["failed"][number]> = [];
  for (const { file } of uploads) {
    const { path, refused = "" } = answers.get(file) ?? {};
    if (path === undefined) failed.push({ path: file.path, message: refused });
    else done.push(path);
  }
  return { done, failed } satisfies UploadResult;
});
