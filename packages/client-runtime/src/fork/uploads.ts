/** The uploads of an app: starts them, asks about names that are taken, and says how far they are. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  FORK_UPLOAD_FILES_MAX,
  type ForkUploadsStartInput,
  type ForkUploadsStartResult,
} from "@t3tools/contracts/fork/files";
import { fileBasename } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Atom from "effect/reactivity/Atom";

import { callWith, type FileNews, type FilesApp, type FilesRoot } from "./fileCalls.ts";
import {
  GIT_LEFT_OUT,
  pathIn,
  takenQuestion,
  uploadOverText,
  type UploadPlace,
  withOwnNames,
} from "./files.ts";
import {
  type FileToSend,
  sendFiles,
  UNTIL_IT_ANSWERS,
  unreadableText,
  UploadError,
  type UploadProgress,
  type UploadResult,
} from "./upload.ts";

export interface RunningUpload extends FilesRoot, UploadPlace {
  readonly id: number;
  readonly paths: ReadonlyArray<string>;
  readonly progress: UploadProgress;
}

export interface PickedFiles {
  /** With their path below the folder into which they go. */
  readonly files: ReadonlyArray<FileToSend>;
  /** The files and folders that this device cannot read. */
  readonly unreadable: ReadonlyArray<string>;
  /** Whether something named `.git` was left out. Every machine refuses it. */
  readonly hasGit: boolean;
}

type IfTaken = ForkUploadsStartInput["ifTaken"];

const pathOf = ({ path }: FileToSend) => path;

export function createUploads(
  app: FilesApp,
  changed: (environmentId: EnvironmentId, news: FileNews | null) => void,
) {
  const { registry, commands, tell } = app;
  const call = callWith(registry);
  const uploadsAtom = Atom.make<ReadonlyArray<RunningUpload>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel("fork:uploads"),
  );
  const stops = new Map<number, AbortController>();
  let lastId = 0;

  /** Null: the person gave up. */
  const run = async (
    root: FilesRoot,
    place: UploadPlace,
    files: ReadonlyArray<FileToSend>,
  ): Promise<UploadResult | null> => {
    const id = ++lastId;
    const target = app.target(root.environmentId);
    const show = (going: ReadonlyArray<FileToSend>) => {
      const bytes = going.reduce((sum, { size }) => sum + size, 0);
      const progress = { files: going.length, filesDone: 0, bytes, bytesDone: 0, isBroken: false };
      const upload = { ...root, ...place, id, paths: going.map(pathOf), progress };
      registry.update(uploadsAtom, (all) => [...all.filter((one) => one.id !== id), upload]);
    };
    const hide = () => registry.update(uploadsAtom, (all) => all.filter((one) => one.id !== id));
    const showProgress = (progress: Partial<UploadProgress>) =>
      registry.update(uploadsAtom, (all) =>
        all.map((one) =>
          one.id === id ? { ...one, progress: { ...one.progress, ...progress } } : one,
        ),
      );

    const ids: Array<string> = [];
    /** Changes nothing in the project yet, so a connection that breaks only means one more try. */
    const start = Effect.fn("fork.startUploads")(function* (
      some: ReadonlyArray<FileToSend>,
      ifTaken: IfTaken,
    ) {
      const refuseAll = (message: string): ForkUploadsStartResult => ({
        uploads: [],
        taken: [],
        refused: some.map(({ path }) => ({ path, message })),
      });
      const wanted = some.map(({ path, size }) => ({ path, size }));
      const { uploads, taken, refused } = yield* Effect.gen(function* () {
        const input = { cwd: root.cwd, files: wanted, ifTaken };
        const answer = yield* Effect.promise(() => call(commands.startUploads, root, input));
        const isBroken = "refused" in answer && (answer.isBroken || target.address() === null);
        showProgress({ isBroken });
        if ("value" in answer) return answer.value;
        if (!isBroken) return refuseAll(answer.refused);
        const { cause } = answer;
        return yield* new UploadError({ reason: "connection", what: root.cwd, cause });
      }).pipe(
        Effect.retry(UNTIL_IT_ANSWERS),
        Effect.catch(({ message }) => Effect.succeed(refuseAll(message))),
      );
      const idOf = new Map(uploads.map((upload) => [upload.path, upload.id]));
      ids.push(...idOf.values());
      return {
        uploads: some.flatMap((file) => {
          const uploadId = idOf.get(file.path);
          return uploadId === undefined ? [] : [{ id: uploadId, file, ifTaken }];
        }),
        taken: some.filter(({ path }) => taken.includes(path)),
        refused,
      };
    });

    const work = Effect.gen(function* () {
      show(files);
      const first = yield* start(files, "ask");
      const uploads = [...first.uploads];
      const refused = [...first.refused];
      if (first.taken.length > 0) {
        hide();
        const question = takenQuestion(first.taken.map(pathOf), place);
        const answer = yield* Effect.promise(() => app.askTaken(question, uploads.length > 0));
        if (answer === null) return null;
        show([...uploads.map(({ file }) => file), ...(answer === "skip" ? [] : first.taken)]);
        if (answer !== "skip") {
          const second = yield* start(first.taken, answer);
          uploads.push(...second.uploads);
          refused.push(...second.refused);
        }
      }
      const answers = new Map(uploads.map(({ file, ifTaken }) => [file, ifTaken]));
      const startAgain = Effect.fnUntraced(function* (file: FileToSend) {
        const again = yield* start([file], answers.get(file) ?? "ask");
        const [upload] = again.uploads;
        if (upload !== undefined) return { id: upload.id };
        const isTaken = `“${fileBasename(file.path)}” already exists.`;
        return { refused: again.refused[0]?.message ?? isTaken };
      });
      const sent = yield* sendFiles({ target, uploads, startAgain, onProgress: showProgress });
      return { ...sent, failed: [...refused, ...sent.failed] };
    });

    const stop = new AbortController();
    stops.set(id, stop);
    const exit = await Effect.runPromiseExit(work, { signal: stop.signal });
    stops.delete(id);
    hide();
    const result = Exit.isSuccess(exit) ? exit.value : null;
    // The machine keeps room for each file that it still waits for.
    if (ids.length > 0 && result?.failed.length !== 0)
      void call(commands.cancelUploads, root, { ids });
    return result;
  };

  const upload = async (
    root: FilesRoot,
    folder: string,
    { files, unreadable, hasGit }: PickedFiles,
  ) => {
    if (files.length + unreadable.length === 0) {
      const detail = hasGit ? GIT_LEFT_OUT : "There are no files in it.";
      return tell({ title: "Nothing to upload", detail, isError: false });
    }
    if (files.length > FORK_UPLOAD_FILES_MAX) {
      const detail = `At most ${FORK_UPLOAD_FILES_MAX} files go up at once. Pack them into an archive first.`;
      return tell({ title: "Not uploaded", detail, isError: true });
    }
    const place = { name: root.name, folder };
    const placed = withOwnNames(files).map((file) => ({
      ...file,
      path: pathIn(folder, file.path),
    }));
    const result = placed.length === 0 ? { done: [], failed: [] } : await run(root, place, placed);
    const paths = result?.done ?? [];
    changed(root.environmentId, paths.length === 0 ? null : { cwd: root.cwd, paths, folder });
    if (result === null) return;
    const failed = [
      ...unreadable.map((path) => ({ path, message: unreadableText(path) })),
      ...result.failed,
    ];
    const { title, detail } = uploadOverText({ done: result.done, failed }, place, hasGit);
    tell({ title, detail, isError: failed.length > 0 });
  };

  return {
    uploadsAtom,
    /** Resolves when it is clear what became of the files. */
    upload,
    stopUpload: (id: number) => stops.get(id)?.abort(),
  } as const;
}
