/** The uploads of an app: starts them, asks about names that are taken, and says how far they are. */
import { FORK_UPLOAD_FILES_MAX, type ForkUploadsStartInput } from "@t3tools/contracts/fork/files";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Atom from "effect/reactivity/Atom";

import { shouldRetryThreadOutboxDelivery } from "../state/threadOutbox.ts";
import { callWith, type FilesApp, type FilesRoot } from "./fileCalls.ts";
import { pathIn, takenQuestion, uploadOverText, type UploadPlace, withOwnNames } from "./files.ts";
import { type FileToSend, sendFiles, UploadError, type UploadProgress } from "./upload.ts";

export interface RunningUpload extends FilesRoot, UploadPlace {
  readonly id: number;
  readonly paths: ReadonlyArray<string>;
  readonly progress: UploadProgress;
}

type IfTaken = ForkUploadsStartInput["ifTaken"];
type Started = ReadonlyArray<{
  readonly id: string;
  readonly file: FileToSend;
  readonly ifTaken: IfTaken;
}>;

export function createUploads(app: FilesApp, hasNew: (root: FilesRoot, folder: string) => void) {
  const { registry, commands, tell } = app;
  const call = callWith(registry);
  const uploadsAtom = Atom.make<ReadonlyArray<RunningUpload>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel("fork:uploads"),
  );
  const stops = new Map<number, AbortController>();
  let lastId = 0;

  const start = async (root: FilesRoot, files: ReadonlyArray<FileToSend>, ifTaken: IfTaken) => {
    const answer = await call(commands.startUploads, root, {
      cwd: root.cwd,
      files: files.map(({ path, size }) => ({ path, size })),
      ifTaken,
    });
    if ("refused" in answer) return answer;
    const ids = new Map(answer.value.uploads.map(({ path, id }) => [path, id]));
    const uploads: Started = files.flatMap((file) => {
      const id = ids.get(file.path);
      return id === undefined ? [] : [{ id, file, ifTaken }];
    });
    return { uploads, taken: files.filter(({ path }) => !ids.has(path)) };
  };
  const cancel = (root: FilesRoot, ids: ReadonlyArray<string>) => {
    if (ids.length > 0) void call(commands.cancelUploads, root, { ids });
  };

  /** Asks about the names that are taken. Null: nothing goes up. */
  const settleNames = async (
    root: FilesRoot,
    place: UploadPlace,
    files: ReadonlyArray<FileToSend>,
  ) => {
    const refuse = (detail: string) => {
      tell({ title: "Not uploaded", detail, isError: true });
      return null;
    };
    const first = await start(root, files, "ask");
    if ("refused" in first) return refuse(first.refused);
    const { taken, uploads } = first;
    if (taken.length === 0) return uploads;
    const question = takenQuestion(
      taken.map(({ path }) => path),
      place,
    );
    const answer = await app.askTaken(question, uploads.length > 0);
    if (answer === "skip") return uploads;
    const second = answer === null ? null : await start(root, taken, answer);
    if (second !== null && "uploads" in second) return [...uploads, ...second.uploads];
    cancel(
      root,
      uploads.map(({ id }) => id),
    );
    return second === null ? null : refuse(second.refused);
  };

  const send = async (root: FilesRoot, place: UploadPlace, uploads: Started) => {
    const id = ++lastId;
    const ids = uploads.map((upload) => upload.id);
    const stop = new AbortController();
    stops.set(id, stop);
    const show = (progress: UploadProgress) =>
      registry.update(uploadsAtom, (all) =>
        all.map((one) => (one.id === id ? { ...one, progress } : one)),
      );
    const bytes = uploads.reduce((sum, { file }) => sum + file.size, 0);
    const progress = { files: uploads.length, filesDone: 0, bytes, bytesDone: 0, isBroken: false };
    const paths = uploads.map(({ file }) => file.path);
    registry.update(uploadsAtom, (all) => [...all, { ...root, ...place, id, paths, progress }]);

    const answers = new Map(uploads.map(({ file, ifTaken }) => [file, ifTaken]));
    const startAgain = Effect.fnUntraced(function* (file: FileToSend) {
      const again = yield* Effect.promise(() => start(root, [file], answers.get(file) ?? "ask"));
      if ("refused" in again) {
        const { refused, cause } = again;
        return shouldRetryThreadOutboxDelivery(cause)
          ? yield* new UploadError({ reason: "connection", what: file.path, cause })
          : { refused };
      }
      const [upload] = again.uploads;
      if (upload === undefined) return { refused: `“${file.path}” already exists.` };
      ids.push(upload.id);
      return { id: upload.id };
    });
    const target = app.target(root.environmentId);
    const exit = await Effect.runPromiseExit(
      sendFiles({ target, uploads, startAgain, onProgress: show }),
      { signal: stop.signal },
    );
    stops.delete(id);
    registry.update(uploadsAtom, (all) => all.filter((one) => one.id !== id));
    hasNew(root, place.folder);
    if (Exit.isFailure(exit)) return cancel(root, ids);
    const { title, detail } = uploadOverText(exit.value, place);
    tell({ title, detail, isError: exit.value.failed.length > 0 });
  };

  const upload = async (root: FilesRoot, folder: string, files: ReadonlyArray<FileToSend>) => {
    if (files.length === 0) return;
    if (files.length > FORK_UPLOAD_FILES_MAX) {
      const detail = `At most ${FORK_UPLOAD_FILES_MAX} files go up at once. Pack them into an archive first.`;
      return tell({ title: "Not uploaded", detail, isError: true });
    }
    const place = { name: root.name, folder };
    const placed = withOwnNames(files).map((file) => ({
      ...file,
      path: pathIn(folder, file.path),
    }));
    const uploads = await settleNames(root, place, placed);
    if (uploads !== null && uploads.length > 0) await send(root, place, uploads);
  };

  return {
    uploadsAtom,
    /** `files` have their path below `folder`. Resolves when it is clear what became of them. */
    upload,
    stopUpload: (id: number) => stops.get(id)?.abort(),
  } as const;
}
