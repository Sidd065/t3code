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
} from "@t3tools/contracts/fork/files";
import { FORK_TRASH_DAYS } from "@t3tools/contracts/fork/trash";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { isOfGit, isWithin, moveInto, placeOf, realPathOr } from "./filePlaces.ts";
import * as ForkDocument from "./ForkDocument.ts";
import {
  errnoOf,
  freeName,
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
    `This disk has no trash for the old “${name}”. Delete it first, or keep both files.`,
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
const isFileError = Schema.is(ForkFileError);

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
};

export class ForkFiles extends Context.Service<
  ForkFiles,
  {
    readonly create: (input: ForkFilesCreateInput) => Effect.Effect<ForkFilePlace, ForkFileError>;
    /** Renames, or moves where the new path is in another folder. */
    readonly move: (input: ForkFilesMoveInput) => Effect.Effect<ForkFilePlace, ForkFileError>;
    readonly remove: (
      input: ForkFilesDeleteInput,
    ) => Effect.Effect<ForkFilesDeleteResult, ForkFileError>;
    /** What can come back from the trash, then again after each change. */
    readonly deleted: Stream.Stream<ReadonlyArray<ForkDeletedFile>>;
    /** Each one has its turn. If some fail, the first failure is the answer. */
    readonly restore: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<ForkDeletedFilesRestoreResult, ForkFileError>;
    readonly deleteNow: (ids: ReadonlyArray<string>) => Effect.Effect<void, ForkFileError>;
    /** Which of these exist already. Fails where nobody may put a file. */
    readonly taken: (
      cwd: string,
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, ForkFileError>;
    /** Puts an uploaded file into its place. */
    readonly put: (input: {
      readonly cwd: string;
      readonly path: string;
      readonly part: string;
      readonly ifTaken: "ask" | "replace" | "keepBoth";
    }) => Effect.Effect<ForkFilePlace, ForkFileError>;
  }
>()("t3/fork/ForkFiles") {}

const Entry = Schema.Struct({
  ...ForkDeletedFile.fields,
  /** The workspace that showed it. */
  cwd: Schema.String,
  trashed: Schema.Struct({ file: Schema.String, note: Schema.String }),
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
      if (isWithin(own, place.file)) return yield* refusal("protected", place.path);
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
  /** The search reads the folder again. Nobody has to wait for that. */
  const refreshSearch = (cwd: string) => Effect.forkIn(entries.refresh(cwd), scope);

  const makeFolderOf = ({ file, path }: Place) =>
    onDisk(path, () => NodeFSP.mkdir(NodePath.dirname(file), { recursive: true }), {
      ...REASONS,
      EEXIST: "noFolder",
    });

  const create = Effect.fn("ForkFiles.create")(function* (input: ForkFilesCreateInput) {
    const { locate } = yield* open(input.cwd);
    const { file, path } = yield* locate(input.path);
    yield* makeFolderOf({ file, path });
    yield* onDisk(path, () =>
      input.kind === "directory"
        ? NodeFSP.mkdir(file)
        : NodeFSP.writeFile(file, "", { flag: "wx" }),
    );
    yield* refreshSearch(input.cwd);
    return { path };
  });

  const move = Effect.fn("ForkFiles.move")(function* (input: ForkFilesMoveInput) {
    const { locate, locateMovable } = yield* open(input.cwd);
    const from = yield* locateMovable(input.path);
    const to = yield* locate(input.to);
    if (from.file === to.file) return { path: to.path };
    if (isWithin(to.file, from.file)) return yield* refusal("intoItself", from.path);
    if (!(yield* onDisk(from.path, () => isThere(from.file)))) {
      return yield* refusal("gone", from.path);
    }
    if (yield* onDisk(to.path, () => isThere(to.file))) return yield* refusal("taken", to.path);
    yield* makeFolderOf(to);
    yield* onDisk(from.path, () => NodeFSP.rename(from.file, to.file));
    yield* refreshSearch(input.cwd);
    return { path: to.path };
  });

  /** Null: the disk of the file has no trash, and the file is still where it was. */
  const toTrash = Effect.fnUntraced(function* (cwd: string, { file, path }: Place) {
    // Other systems lay their trash out in ways of their own.
    if ((yield* HostProcess.Platform) !== "linux") return null;
    const { XDG_DATA_HOME } = yield* HostProcess.Environment;
    const dataHome =
      XDG_DATA_HOME || NodePath.join(yield* HostProcess.HomeDirectory, ".local/share");
    const now = yield* DateTime.now;
    const onItsClock = DateTime.formatIsoOffset(DateTime.setZone(now, DateTime.zoneMakeLocal()));
    const isFolder = (yield* onDisk(path, () => NodeFSP.lstat(file))).isDirectory();
    const trashed = yield* onDisk(path, () => moveToTrash(file, dataHome, onItsClock.slice(0, 19)));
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
  const remember = (trashed: ReadonlyArray<Entry>) =>
    trashed.length === 0
      ? Effect.void
      : document
          .modify((before) => [...before, ...trashed])
          .pipe(
            // It is in the trash of the machine, only not in our list of it.
            Effect.catch((cause) => Effect.logWarning("fork.trashed-file-not-listed", { cause })),
            Effect.asVoid,
          );

  const remove = Effect.fn("ForkFiles.remove")(function* (input: ForkFilesDeleteInput) {
    const trashed: Array<Entry> = [];
    const withoutTrash: Array<string> = [];
    const failed: Array<{ path: string; message: string }> = [];
    const { locateMovable } = yield* open(input.cwd);
    const removeOne = Effect.fnUntraced(function* (relativePath: string) {
      const place = yield* locateMovable(relativePath);
      if (input.forGood) {
        return yield* onDisk(place.path, () => NodeFSP.rm(place.file, { recursive: true }));
      }
      const entry = yield* toTrash(input.cwd, place);
      if (entry === null) withoutTrash.push(place.path);
      else trashed.push(entry);
    });
    for (const path of withoutNested(input.paths)) {
      const result = yield* Effect.result(removeOne(path));
      if (Result.isFailure(result)) failed.push({ path, message: result.failure.message });
    }
    yield* remember(trashed);
    yield* refreshSearch(input.cwd);
    return { ids: trashed.map(({ id }) => id), withoutTrash, failed };
  }, Effect.uninterruptible);

  const forget = (id: string) =>
    document.modify((before) =>
      before.some((entry) => entry.id === id) ? before.filter((entry) => entry.id !== id) : before,
    );
  /**
   * The entry goes after the work, so a crash in between costs nothing: `settle` finds the rest. It
   * also goes when somebody emptied the trash.
   */
  const settling = yield* KeyedLock.make<string>();
  const withEntry = <A>(id: string, work: (entry: Entry) => Effect.Effect<A, ForkFileError>) =>
    settling.withLock(
      id,
      Effect.gen(function* () {
        const entry = (yield* document.get).find((one) => one.id === id);
        if (entry === undefined) return [];
        const done = yield* work(entry).pipe(
          Effect.tapError(({ reason }) => (reason === "gone" ? forget(id) : Effect.void)),
        );
        yield* forget(id);
        return [done];
      }).pipe(
        Effect.mapError((cause) =>
          isFileError(cause) ? cause : refusal("failed", "The list", cause),
        ),
        Effect.uninterruptible,
      ),
    );

  const restore = Effect.fn("ForkFiles.restore")(function* (ids: ReadonlyArray<string>) {
    const [paths, [failure]] = yield* Effect.partition(ids, (id) =>
      withEntry(id, ({ cwd, path, trashed }) =>
        onDisk(NodePath.basename(path), () => takeFromTrash(trashed, path)).pipe(
          Effect.tap(refreshSearch(cwd)),
        ),
      ),
    );
    if (failure !== undefined) return yield* failure;
    return { paths: paths.flat() };
  });
  const deleteNow = Effect.fn("ForkFiles.deleteNow")(function* (ids: ReadonlyArray<string>) {
    const [, [failure]] = yield* Effect.partition(ids, (id) =>
      withEntry(id, ({ path, trashed }) =>
        onDisk(NodePath.basename(path), () => removeFromTrash(trashed)),
      ),
    );
    if (failure !== undefined) return yield* failure;
  });

  const taken: ForkFiles["Service"]["taken"] = Effect.fn("ForkFiles.taken")(function* (cwd, paths) {
    const { locate } = yield* open(cwd);
    const present: Array<string> = [];
    for (const relativePath of paths) {
      const { file, path } = yield* locate(relativePath);
      if (yield* onDisk(path, () => isThere(file))) present.push(relativePath);
    }
    return present;
  });

  /** The old file goes to the trash, and comes back if the new one does not get its place. */
  const replace = Effect.fnUntraced(function* (cwd: string, place: Place, part: string) {
    const old = yield* onDisk(place.path, () => NodeFSP.lstat(place.file));
    if (old.isDirectory()) return yield* refusal("isFolder", place.path);
    // A script that can be started stays one.
    if (old.isFile()) yield* onDisk(place.path, () => NodeFSP.chmod(part, old.mode & 0o777));
    const entry = yield* toTrash(cwd, place);
    // The question said that the old file can come back.
    if (entry === null) return yield* refusal("noTrash", place.path);
    yield* remember([entry]);
    yield* onDisk(place.path, () => moveInto(part, place.file)).pipe(
      Effect.tapError(() => Effect.ignore(restore([entry.id]))),
    );
  });

  const put: ForkFiles["Service"]["put"] = Effect.fn("ForkFiles.put")(function* (input) {
    const { locate } = yield* open(input.cwd);
    const { file, path } = yield* locate(input.path);
    yield* makeFolderOf({ file, path });
    let placed = path;
    if (!(yield* onDisk(path, () => isThere(file)))) {
      yield* onDisk(path, () => moveInto(input.part, file));
    } else if (input.ifTaken === "replace") {
      yield* replace(input.cwd, { file, path }, input.part);
    } else if (input.ifTaken === "keepBoth") {
      const free = yield* onDisk(path, () => freeName(file));
      yield* onDisk(path, () => moveInto(input.part, free));
      placed = NodePath.join(NodePath.dirname(path), NodePath.basename(free));
    } else {
      return yield* refusal("taken", path);
    }
    yield* refreshSearch(input.cwd);
    return { path: placed };
  }, Effect.uninterruptible);

  /** A file whose time is over goes for good, and one that left the trash goes from the list. */
  const settle = Effect.fnUntraced(function* ({ id, endsAt, path, trashed }: Entry) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (Date.parse(endsAt) <= now) return yield* deleteNow([id]);
    if (!(yield* onDisk(path, () => isThere(trashed.file)))) yield* forget(id);
  });
  yield* forkParked(
    Stream.runForEach(Stream.tick("6 hours"), () =>
      Effect.flatMap(document.get, (all) =>
        Effect.forEach(all, (entry) => Effect.ignore(settle(entry), { log: true }), {
          discard: true,
        }),
      ),
    ),
  );

  return ForkFiles.of({
    create,
    move,
    remove,
    deleted: document.changes.pipe(
      Stream.map((all) => all.map(Struct.pick(["id", "path", "kind", "deletedAt", "endsAt"]))),
    ),
    restore,
    deleteNow,
    taken,
    put,
  });
});

export const layer = Layer.effect(ForkFiles, make);
