/** What a person changes in the folders of a machine: new, renamed, deleted and uploaded files. */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";

/** Takes the pieces of an upload, `POST <prefix><id>?offset=<bytes so far>`. */
export const FORK_UPLOAD_PATH = "/api/fork/uploads/";
/** So many files go up in one go. */
export const FORK_UPLOAD_FILES_MAX = 1_000;

/** The folder that a file panel shows: of a project, or a thread's worktree. */
const Root = TrimmedNonEmptyString;
/** Below that folder, with `/` between the parts. A name can start or end with a space. */
const Entry = Schema.NonEmptyString.check(Schema.isMaxLength(4096));

export const ForkFilePlace = Schema.Struct({ path: Entry });
export type ForkFilePlace = typeof ForkFilePlace.Type;

export const ForkFileKind = Schema.Literals(["file", "directory"]);
export type ForkFileKind = typeof ForkFileKind.Type;

export const ForkFilesCreateInput = Schema.Struct({ cwd: Root, path: Entry, kind: ForkFileKind });
export type ForkFilesCreateInput = typeof ForkFilesCreateInput.Type;

export const ForkFilesMoveInput = Schema.Struct({ cwd: Root, path: Entry, to: Entry });
export type ForkFilesMoveInput = typeof ForkFilesMoveInput.Type;

/** An entry that is not where somebody wanted it, and why. */
export const ForkFileStays = Schema.Struct({ path: Entry, message: Schema.String });
export type ForkFileStays = typeof ForkFileStays.Type;

export const ForkFilesDeleteInput = Schema.Struct({
  cwd: Root,
  paths: Schema.Array(Entry),
  /** Past the trash, for places that have none. */
  forGood: Schema.optionalKey(Schema.Literal(true)),
});
export type ForkFilesDeleteInput = typeof ForkFilesDeleteInput.Type;

export const ForkFilesDeleteResult = Schema.Struct({
  /** What went to the trash. `deletedFilesRestore` takes these. */
  ids: Schema.Array(Schema.String),
  /** Still there, because the trash cannot take them. */
  withoutTrash: Schema.Array(Entry),
  /** Still there for another reason. */
  failed: Schema.Array(ForkFileStays),
});
export type ForkFilesDeleteResult = typeof ForkFilesDeleteResult.Type;

export const ForkDeletedFile = Schema.Struct({
  id: Schema.String,
  /** Where it was, from the root of the disk. */
  path: Schema.String,
  kind: ForkFileKind,
  deletedAt: IsoDateTime,
  /** From then on nobody can bring it back. */
  endsAt: IsoDateTime,
});
export type ForkDeletedFile = typeof ForkDeletedFile.Type;

export const ForkDeletedFilesInput = Schema.Struct({ ids: Schema.Array(Schema.String) });
export type ForkDeletedFilesInput = typeof ForkDeletedFilesInput.Type;

export const ForkDeletedFilesRestoreResult = Schema.Struct({
  /** Where they are now, from the root of the disk. A name that was taken has a number. */
  paths: Schema.Array(Schema.String),
  /** Still in the trash, or gone from there. */
  failed: Schema.Array(ForkFileStays),
});
export type ForkDeletedFilesRestoreResult = typeof ForkDeletedFilesRestoreResult.Type;

export const ForkUploadsStartInput = Schema.Struct({
  cwd: Root,
  files: Schema.Array(Schema.Struct({ path: Entry, size: NonNegativeInt })).check(
    Schema.isMaxLength(FORK_UPLOAD_FILES_MAX),
  ),
  /** `ask` starts only those whose name is free. */
  ifTaken: Schema.Literals(["ask", "replace", "keepBoth"]),
});
export type ForkUploadsStartInput = typeof ForkUploadsStartInput.Type;

export const ForkUploadsStartResult = Schema.Struct({
  /** Whoever knows the id can send the file. */
  uploads: Schema.Array(Schema.Struct({ path: Entry, id: Schema.String })),
  taken: Schema.Array(Entry),
  /** Nobody can put these there. */
  refused: Schema.Array(ForkFileStays),
});
export type ForkUploadsStartResult = typeof ForkUploadsStartResult.Type;

export const ForkUploadsCancelInput = Schema.Struct({ ids: Schema.Array(Schema.String) });
export type ForkUploadsCancelInput = typeof ForkUploadsCancelInput.Type;

/** What the server answers to each piece, and to the question how far it is. */
export const ForkUploadState = Schema.Struct({
  received: NonNegativeInt,
  /** Where the file is now, once it is complete. */
  path: Schema.optionalKey(Entry),
  /** Why the upload is over without the file. */
  refused: Schema.optionalKey(Schema.String),
});
export type ForkUploadState = typeof ForkUploadState.Type;
