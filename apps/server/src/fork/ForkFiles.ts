// oxlint-disable effecttsgo/node-builtin-import -- A link is changed as a link, and Effect's FileSystem follows links.
/**
 * What a person changes in the folders of their projects. Nothing is overwritten unasked, and what
 * is deleted goes to the trash of the machine, from where it comes back for 30 days.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  ForkDeletedFile,
  type ForkDeletedFilesRestoreResult,
  type ForkFilePlace,
  type ForkFilesCreateInput,
  type ForkFilesDeleteInput,
  type ForkFilesDeleteResult,
  type ForkFilesMoveInput,
  type ForkFileStays,
  type ForkUploadsStartInput,
} from "@t3tools/contracts/fork/files";
import { FORK_TRASH_DAYS } from "@t3tools/contracts/fork/trash";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import {
  checkWritable,
  copyEntry,
  isOfGit,
  isWithin,
  moveInto,
  placeOf,
  realPathOr,
} from "./filePlaces.ts";
import * as ForkDocument from "./ForkDocument.ts";
import {
  checkTrashed,
  errnoOf,
  freeName,
  hasTrash,
  isThere,
  moveToTrash,
  removeFromTrash,
  takeFromTrash,
} from "./machineTrash.ts";

const Reason = Schema.Literals([
  "outside",
  "protected",
  "project",
  "taken",
  "gone",
  "intoItself",
  "noFolder",
  "isFolder",
  "noTrash",
  "noDisk",
  "otherDisk",
  "badName",
  "noPermission",
  "full",
  "failed",
]);
type Reason = typeof Reason.Type;

const REFUSALS: Readonly<Record<Reason, (name: string) => string>> = {
  outside: () => "This folder does not belong to a project on this machine.",
  protected: (name) => `“${name}” belongs to Git or to this app.`,
  project: (name) => `The project “${name}” is in this folder. Remove it from the app first.`,
  taken: (name) => `“${name}” already exists.`,
  gone: (name) => `“${name}” is not there any more.`,
  intoItself: (name) => `“${name}” cannot be moved into itself.`,
  noFolder: (name) => `A part of “${name}” is a file and not a folder.`,
  isFolder: (name) => `“${name}” is a folder, and a file cannot replace it.`,
  noTrash: (name) =>
    `The old “${name}” cannot go to the trash here. Delete it first, or keep both files.`,
  noDisk: (name) => `“${name}” is on a disk that is not connected to this machine.`,
  otherDisk: (name) => `“${name}” cannot be moved to another disk.`,
  badName: (name) => `“${name}” cannot be used as a name.`,
  noPermission: (name) => `There is no permission to change “${name}”.`,
  full: () => "The disk of this machine is full.",
  failed: (name) => `“${name}” could not be changed.`,
};

export class ForkFileError extends Schema.TaggedError<ForkFileError>()("ForkFileError", {
  reason: Reason,
  /** The file as the person sees it, or the project. */
  what: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return REFUSALS[this.reason](this.what);
  }
}

const REASONS: Readonly<Record<string, Reason>> = {
  EEXIST: "taken",
  ENOTEMPTY: "taken",
  ENOENT: "gone",
  ENOTDIR: "noFolder",
  EINVAL: "badName",
  ENAMETOOLONG: "badName",
  EACCES: "noPermission",
  EPERM: "noPermission",
  EROFS: "noPermission",
  ENOSPC: "full",
  EDQUOT: "full",
  ENODEV: "noDisk",
  EXDEV: "otherDisk",
};
/** So many at a time: the apps do not get the whole list for each file, and a crash costs little. */
const AT_ONCE = 50;
/** Of many changes in a row the search only needs to see the last one. */
const SEARCH_AFTER = "300 millis";

type IfTaken = ForkUploadsStartInput["ifTaken"];

export class ForkFiles extends Context.Service<
  ForkFiles,
  {
    readonly create: (input: ForkFilesCreateInput) => Effect.Effect<ForkFilePlace, ForkFileError>;
    /** Renames, or moves where the new path is in another folder. */
    readonly copy: (input: ForkFilesMoveInput) => Effect.Effect<ForkFilePlace, ForkFileError>;
    readonly move: (input: ForkFilesMoveInput) => Effect.Effect<ForkFilePlace, ForkFileError>;
    readonly remove: (
      input: ForkFilesDeleteInput,
    ) => Effect.Effect<ForkFilesDeleteResult, ForkFileError>;
    /** What can come back from the trash, then again after each change. */
    readonly deleted: Stream.Stream<ReadonlyArray<ForkDeletedFile>>;
    /** Each one has its turn. Fails if none came back. */
    readonly restore: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<ForkDeletedFilesRestoreResult, ForkFileError>;
    readonly deleteNow: (ids: ReadonlyArray<string>) => Effect.Effect<void, ForkFileError>;
    /** What stands in the way of files that are still to come. `put` checks it once more. */
    readonly survey: (
      cwd: string,
      paths: ReadonlyArray<string>,
      ifTaken: IfTaken,
    ) => Effect.Effect<
      { readonly taken: ReadonlyArray<string>; readonly refused: ReadonlyArray<ForkFileStays> },
      ForkFileError
    >;
    /** Puts an uploaded file into its place. */
    readonly put: (input: {
      readonly cwd: string;
      readonly path: string;
      readonly part: string;
      readonly ifTaken: IfTaken;
    }) => Effect.Effect<ForkFilePlace, ForkFileError>;
  }
>()("t3/fork/ForkFiles") {}

const Entry = Schema.Struct({
  ...ForkDeletedFile.fields,
  /** The workspace that showed it. */
  cwd: Schema.String,
  trashed: Schema.Struct({
    file: Schema.String,
    note: Schema.String,
    says: Schema.String,
    disk: Schema.NullOr(Schema.String),
  }),
});
type Entry = typeof Entry.Type;
const Entries = Schema.Array(Entry);
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Entries));
const encode = Schema.encodeEffect(Schema.fromJsonString(Entries));

/** Files that went with a folder of the same list are gone already. */
const withoutNested = (paths: ReadonlyArray<string>) =>
  [...new Set(paths)].filter((path) => !paths.some((other) => path.startsWith(`${other}/`)));

const refusal = (reason: Reason, what: string, cause?: unknown) =>
  new ForkFileError({ reason, what, ...(cause === undefined ? {} : { cause }) });

/** Runs file work, and says of what fails why in the words of this service. */
export const onDisk = <A>(what: string, work: () => Promise<A>, reasons = REASONS) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => refusal(reasons[errnoOf(cause) ?? ""] ?? "failed", what, cause),
  });

/** An entry of a workspace, by its name there and by its place on the disk. */
interface Place {
  readonly path: string;
  readonly file: string;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const workspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const document = yield* ForkDocument.open<ReadonlyArray<Entry>>({
    key: "files",
    empty: [],
    decode,
    encode,
  });

  /** Checks the workspace once, and gives what finds its entries. */
  const open = Effect.fnUntraced(function* (cwd: string) {
    yield* workspaces
      .assertContains(cwd)
      .pipe(Effect.mapError((cause) => refusal("outside", cwd, cause)));
    const own = yield* Effect.promise(() => realPathOr(config.stateDir));
    const worktrees = yield* Effect.promise(() => realPathOr(config.worktreesDir));

    const locate = Effect.fnUntraced(function* (relativePath: string) {
      const { path } = yield* workspacePaths
        .resolveRelativePathWithinRoot({ workspaceRoot: cwd, relativePath })
        .pipe(
          Effect.mapBoth({
            onSuccess: (known) => ({ path: known.relativePath }),
            onFailure: (cause) => refusal("outside", relativePath, cause),
          }),
        );
      const file = yield* onDisk(path, () => placeOf(cwd, path));
      if (file === null) return yield* refusal("outside", path);
      if (isWithin(file, own) || (yield* onDisk(path, () => isOfGit(file)))) {
        return yield* refusal("protected", path);
      }
      return { path, file } satisfies Place;
    });

    /** For what leaves its place: the app needs its own data and the folders of the projects. */
    const locateMovable = Effect.fnUntraced(function* (relativePath: string) {
      const place = yield* locate(relativePath);
      if (isWithin(own, place.file) || isWithin(worktrees, place.file)) {
        return yield* refusal("protected", place.path);
      }
      const shells = yield* projects
        .listShells()
        .pipe(Effect.mapError((cause) => refusal("failed", place.path, cause)));
      for (const { workspaceRoot, title } of shells) {
        const root = yield* Effect.promise(() => realPathOr(workspaceRoot));
        if (isWithin(root, place.file)) return yield* refusal("project", title);
      }
      return place;
    });
    return { locate, locateMovable };
  });
  /** The folders that the search is about to read again. Nobody has to wait for that. */
  const toSearch = new Set<string>();
  const searching = yield* Semaphore.make(1);
  const refreshSearch = (cwd: string) =>
    Effect.suspend(() => {
      if (toSearch.has(cwd)) return Effect.void;
      toSearch.add(cwd);
      return Effect.sync(() => toSearch.delete(cwd)).pipe(
        Effect.andThen(entries.refresh(cwd)),
        Effect.delay(SEARCH_AFTER),
        searching.withPermits(1),
        Effect.forkIn(scope),
      );
    });

  /** Between the look at a name and its use nothing else of ours gets into the folder. */
  const placing = yield* KeyedLock.make<string>();
  const placeAlone = <A, E>(file: string, work: Effect.Effect<A, E>) =>
    placing.withLock(NodePath.dirname(file), work);

  const makeFolderOf = ({ file, path }: Place) =>
    onDisk(path, () => NodeFSP.mkdir(NodePath.dirname(file), { recursive: true }), {
      ...REASONS,
      EEXIST: "noFolder",
    });

  const create = Effect.fn("ForkFiles.create")(function* (input: ForkFilesCreateInput) {
    const { locate } = yield* open(input.cwd);
    const { file, path } = yield* locate(input.path);
    yield* makeFolderOf({ file, path });
    yield* placeAlone(
      file,
      onDisk(path, () =>
        input.kind === "directory"
          ? NodeFSP.mkdir(file)
          : NodeFSP.writeFile(file, "", { flag: "wx" }),
      ),
    );
    yield* refreshSearch(input.cwd);
    return { path };
  });

  const transfer = Effect.fnUntraced(function* (input: ForkFilesMoveInput, copying: boolean) {
    const { locate, locateMovable } = yield* open(input.cwd);
    const from = yield* locateMovable(input.path);
    const to = yield* locate(input.to);
    if (!copying && from.file === to.file) return { path: to.path };
    if (isWithin(to.file, from.file)) return yield* refusal("intoItself", from.path);
    if (!(yield* onDisk(from.path, () => isThere(from.file)))) {
      return yield* refusal("gone", from.path);
    }
    yield* placeAlone(
      to.file,
      Effect.gen(function* () {
        if (yield* onDisk(to.path, () => isThere(to.file))) return yield* refusal("taken", to.path);
        yield* makeFolderOf(to);
        yield* onDisk(from.path, () =>
          copying ? copyEntry(from.file, to.file) : NodeFSP.rename(from.file, to.file),
        );
      }),
    );
    yield* refreshSearch(input.cwd);
    return { path: to.path };
  });

  const move = Effect.fn("ForkFiles.move")((input: ForkFilesMoveInput) => transfer(input, false));
  const copy = Effect.fn("ForkFiles.copy")((input: ForkFilesMoveInput) => transfer(input, true));

  /** The folder with the trash in it. Null: other systems lay theirs out in ways of their own. */
  const homeOfTrash = Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "linux") return null;
    const { XDG_DATA_HOME } = yield* HostProcess.Environment;
    return XDG_DATA_HOME || NodePath.join(yield* HostProcess.HomeDirectory, ".local/share");
  });

  /** Null: the trash cannot take it, and it is still where it was. */
  const toTrash = Effect.fnUntraced(function* (cwd: string, { file, path }: Place) {
    const home = yield* homeOfTrash;
    if (home === null) return null;
    const now = yield* DateTime.now;
    const onItsClock = DateTime.formatIsoOffset(DateTime.setZone(now, DateTime.zoneMakeLocal()));
    const isFolder = (yield* onDisk(path, () => NodeFSP.lstat(file))).isDirectory();
    const trashed = yield* onDisk(path, () => moveToTrash(file, home, onItsClock.slice(0, 19)));
    if (trashed === null) return null;
    return {
      id: yield* random.uuidV4(),
      path: file,
      kind: isFolder ? "directory" : "file",
      deletedAt: DateTime.formatIso(now),
      endsAt: DateTime.formatIso(DateTime.add(now, { days: FORK_TRASH_DAYS })),
      cwd,
      trashed,
    } satisfies Entry;
  });
  const bringBack = ({ path, trashed }: Entry) =>
    onDisk(NodePath.basename(path), () => takeFromTrash(trashed, path));
  /** False: the list could not be saved. Then nobody could bring them back, and they stay. */
  const remember = (trashed: ReadonlyArray<Entry>) =>
    trashed.length === 0
      ? Effect.succeed(true)
      : document
          .modify((before) => [...before, ...trashed])
          .pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("fork.trashed-files-not-listed", { cause }).pipe(
                Effect.andThen(Effect.partition(trashed, bringBack)),
                Effect.as(false),
              ),
            ),
          );

  const remove = Effect.fn("ForkFiles.remove")(function* (input: ForkFilesDeleteInput) {
    const ids: Array<string> = [];
    const withoutTrash: Array<string> = [];
    const failed: Array<ForkFileStays> = [];
    const { locateMovable } = yield* open(input.cwd);
    const removeSome = Effect.fnUntraced(function* (paths: ReadonlyArray<string>) {
      const trashed = new Map<string, Entry>();
      const removeOne = Effect.fnUntraced(function* (relativePath: string) {
        const place = yield* locateMovable(relativePath);
        if (input.forGood) {
          return yield* onDisk(place.path, () => NodeFSP.rm(place.file, { recursive: true }));
        }
        const entry = yield* toTrash(input.cwd, place);
        if (entry === null) withoutTrash.push(place.path);
        else trashed.set(place.path, entry);
      });
      for (const path of paths) {
        const result = yield* Effect.result(removeOne(path));
        if (Result.isFailure(result)) failed.push({ path, message: result.failure.message });
      }
      if (yield* remember([...trashed.values()])) {
        ids.push(...[...trashed.values()].map(({ id }) => id));
      } else {
        withoutTrash.push(...trashed.keys());
      }
    });
    yield* Effect.forEach(Arr.chunksOf(withoutNested(input.paths), AT_ONCE), removeSome, {
      discard: true,
    });
    yield* refreshSearch(input.cwd);
    return { ids, withoutTrash, failed };
  }, Effect.uninterruptible);

  const forget = (ids: ReadonlySet<string>) =>
    Effect.ignore(
      document.modify((before) =>
        ids.size === 0 ? before : before.filter(({ id }) => !ids.has(id)),
      ),
      { log: true },
    );
  const settling = yield* Semaphore.make(1);
  /**
   * Works on entries, which then leave the list. That comes last, so a crash in between costs
   * nothing: `settle` finds the rest.
   */
  const settleEach = Effect.fnUntraced(function* <A>(
    ids: ReadonlyArray<string>,
    work: (entry: Entry) => Effect.Effect<A, ForkFileError>,
  ) {
    const done: Array<A> = [];
    const failed: Array<ForkFileError> = [];
    const settleSome = Effect.fnUntraced(function* (some: ReadonlyArray<string>) {
      const listed = new Map((yield* document.get).map((entry) => [entry.id, entry]));
      const over = new Set<string>();
      for (const entry of some.flatMap((id) => listed.get(id) ?? [])) {
        const result = yield* Effect.result(work(entry));
        if (Result.isSuccess(result)) done.push(result.success);
        else failed.push(result.failure);
        // Somebody emptied the trash.
        if (Result.isSuccess(result) || result.failure.reason === "gone") over.add(entry.id);
      }
      yield* forget(over);
    }, settling.withPermits(1));
    yield* Effect.forEach(Arr.chunksOf(ids, AT_ONCE), settleSome, { discard: true });
    return { done, failed };
  });

  const restore = Effect.fn("ForkFiles.restore")(function* (ids: ReadonlyArray<string>) {
    const { done, failed } = yield* settleEach(ids, (entry) =>
      Effect.tap(placeAlone(entry.path, bringBack(entry)), refreshSearch(entry.cwd)),
    );
    const [first] = failed;
    if (first !== undefined && done.length === 0) return yield* first;
    return { paths: done, failed: failed.map(({ what, message }) => ({ path: what, message })) };
  }, Effect.uninterruptible);
  const deleteNow = Effect.fn("ForkFiles.deleteNow")(function* (ids: ReadonlyArray<string>) {
    const { failed } = yield* settleEach(ids, ({ path, trashed }) =>
      onDisk(NodePath.basename(path), () => removeFromTrash(trashed)).pipe(
        Effect.catchIf(
          ({ reason }) => reason === "gone",
          () => Effect.void,
        ),
      ),
    );
    const [first] = failed;
    if (first !== undefined) return yield* first;
  }, Effect.uninterruptible);

  /** The old file that a new one replaces. */
  const replaceable = Effect.fnUntraced(function* ({ file, path }: Place) {
    const old = yield* onDisk(path, () => NodeFSP.lstat(file));
    if (old.isDirectory()) return yield* refusal("isFolder", path);
    return old;
  });

  const survey: ForkFiles["Service"]["survey"] = Effect.fn("ForkFiles.survey")(
    function* (cwd, paths, ifTaken) {
      const { locate } = yield* open(cwd);
      const home = yield* homeOfTrash;
      const taken: Array<string> = [];
      const refused: Array<ForkFileStays> = [];
      const look = Effect.fnUntraced(function* (relativePath: string) {
        const place = yield* locate(relativePath);
        const { file, path } = place;
        yield* onDisk(path, () => checkWritable(NodePath.dirname(file)));
        if (!(yield* onDisk(path, () => isThere(file)))) return;
        if (ifTaken === "ask") taken.push(relativePath);
        if (ifTaken !== "replace") return;
        yield* replaceable(place);
        if (home === null || !(yield* onDisk(path, () => hasTrash(file, home)))) {
          return yield* refusal("noTrash", path);
        }
      });
      for (const path of paths) {
        const result = yield* Effect.result(look(path));
        if (Result.isFailure(result)) refused.push({ path, message: result.failure.message });
      }
      return { taken, refused };
    },
  );

  /** The old file goes to the trash, and comes back if the new one does not get its place. */
  const replace = Effect.fnUntraced(function* (cwd: string, place: Place, part: string) {
    const old = yield* replaceable(place);
    // A script that can be started stays one.
    if (old.isFile()) yield* onDisk(place.path, () => NodeFSP.chmod(part, old.mode & 0o777));
    const entry = yield* toTrash(cwd, place);
    // The question said that the old file can come back.
    if (entry === null || !(yield* remember([entry]))) {
      return yield* refusal("noTrash", place.path);
    }
    yield* onDisk(place.path, () => moveInto(part, place.file)).pipe(
      Effect.tapError(() =>
        Effect.ignore(Effect.andThen(bringBack(entry), forget(new Set([entry.id])))),
      ),
    );
  });

  const put: ForkFiles["Service"]["put"] = Effect.fn("ForkFiles.put")(function* (input) {
    const { locate } = yield* open(input.cwd);
    const place = yield* locate(input.path);
    const { file, path } = place;
    yield* makeFolderOf(place);
    const placed = yield* placeAlone(
      file,
      Effect.gen(function* () {
        const isTaken = yield* onDisk(path, () => isThere(file));
        if (isTaken && input.ifTaken === "ask") return yield* refusal("taken", path);
        if (isTaken && input.ifTaken === "replace") {
          yield* replace(input.cwd, place, input.part);
          return path;
        }
        const free = yield* onDisk(path, () => freeName(file));
        yield* onDisk(path, () => moveInto(input.part, free));
        return NodePath.join(NodePath.dirname(path), NodePath.basename(free));
      }),
    );
    yield* refreshSearch(input.cwd);
    return { path: placed };
  }, Effect.uninterruptible);

  /** What left the trash goes from the list, and what was in it for long enough goes for good. */
  const settle = Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const all = yield* document.get;
    const [, left] = yield* Effect.partition(all, ({ id, path, trashed }) =>
      Effect.mapError(
        onDisk(path, () => checkTrashed(trashed)),
        ({ reason }) => ({ id, reason }),
      ),
    );
    yield* forget(new Set(left.filter(({ reason }) => reason === "gone").map(({ id }) => id)));
    yield* deleteNow(all.filter(({ endsAt }) => Date.parse(endsAt) <= now).map(({ id }) => id));
  });
  yield* forkParked(
    Stream.runForEach(Stream.tick("6 hours"), () => Effect.ignore(settle, { log: true })),
  );

  return ForkFiles.of({
    create,
    move,
    copy,
    remove,
    deleted: document.changes.pipe(
      Stream.map((all) => all.map(Struct.pick(["id", "path", "kind", "deletedAt", "endsAt"]))),
    ),
    restore,
    deleteNow,
    survey,
    put,
  });
});

export const layer = Layer.effect(ForkFiles, make);
