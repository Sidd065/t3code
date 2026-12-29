/** The names and words around the files that a person changes on a machine, for web and phone. */
import type { ForkDeletedFile, ForkFileKind } from "@t3tools/contracts/fork/files";
import { FORK_TRASH_DAYS } from "@t3tools/contracts/fork/trash";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { fileBasename } from "@t3tools/shared/path";

import type { FileNews } from "./fileCalls.ts";
import type { TrashMachine } from "./machines.ts";
import { timeLeft } from "./timeLeft.ts";
import type { UploadProgress, UploadResult } from "./upload.ts";

/** The feature level of a server that changes files. */
export const FILES_LEVEL = 4;

export interface FileQuestion {
  readonly title: string;
  readonly message: string;
}

export interface FileEntry {
  /** Below the folder that the file panel shows. */
  readonly path: string;
  readonly kind: ForkFileKind;
}

const LISTED = 5;

/** The name of an entry. On Linux it can contain a `\\`, which `fileBasename` takes for the end of a folder. */
export const nameOf = (path: string) => path.split("/").findLast((part) => part !== "") ?? path;

/** The folder of an entry, and nothing for one at the top. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Whether a path is that of an entry, or lies in it. */
export const isIn = (path: string, entryPath: string) =>
  path === entryPath || path.startsWith(`${entryPath}/`);

/** The new path of an entry that was moved, or lies in what was moved. Null: it is elsewhere. */
export const movedPath = (path: string, { from, to }: NonNullable<FileNews["moved"]>) =>
  isIn(path, from) ? to + path.slice(from.length) : null;

/** The folders that have to be open to show what is new, and those that were `open` before a move. */
export const foldersToOpen = (
  { folder, moved }: FileNews,
  open: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  // "a/b" gives "a" and "a/b".
  ...(folder === "" ? [] : folder.split("/").map((_, at, all) => all.slice(0, at + 1).join("/"))),
  ...(moved === undefined ? [] : open.flatMap((path) => movedPath(path, moved) ?? [])),
];

export const pathIn = (folder: string, path: string) =>
  folder === "" ? path : `${folder}/${path}`;

/**
 * The path of an entry that somebody names `typed` in a folder. A path is welcome too: it leads on
 * from the folder, or from the top with a `/` in front. With a `/` at the end the entry keeps `name`.
 * Null: that is no name.
 */
export function placeOf(folder: string, typed: string, name = ""): string | null {
  const text = typed.trim();
  const isFolder = text.endsWith("/");
  if (text === "" || (isFolder && name === "")) return null;
  const parts: Array<string> = [];
  for (const part of `${text.startsWith("/") ? "" : folder}/${text}${isFolder ? name : ""}`.split(
    "/",
  )) {
    if (part === "" || part === ".") continue;
    // What leads out of the project stays in, so that the machine says why it refuses.
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  return parts.length === 0 ? null : parts.join("/");
}

/** Two photos from different albums can have the same name. The second one becomes "name (2).jpg". */
export function withOwnNames<File extends { readonly path: string }>(
  chosen: ReadonlyArray<File>,
): ReadonlyArray<File> {
  const names = new Set(chosen.map(({ path }) => path));
  const seen = new Set<string>();
  return chosen.map((file) => {
    let { path } = file;
    const [, stem = path, ending = ""] = /^(.*[^/])(\.[^./]+)$/.exec(path) ?? [];
    for (let count = 2; seen.has(path) || (path !== file.path && names.has(path)); count++) {
      path = `${stem} (${count})${ending}`;
    }
    seen.add(path);
    return path === file.path ? file : { ...file, path };
  });
}

const quoted = (path: string) => `“${nameOf(path)}”`;
const files = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;
const folders = (count: number) => `${count} ${count === 1 ? "folder" : "folders"}`;
/** One by its name, several by their number. */
const named = (entries: ReadonlyArray<FileEntry>) => {
  const [first] = entries;
  if (first !== undefined && entries.length === 1) return quoted(first.path);
  const folderCount = entries.filter(({ kind }) => kind === "directory").length;
  const fileCount = entries.length - folderCount;
  return [
    ...(fileCount === 0 ? [] : [files(fileCount)]),
    ...(folderCount === 0 ? [] : [folders(folderCount)]),
  ].join(" and ");
};
/** `top` is what the app calls the top folder. */
export const folderName = (folder: string, top: string) => (folder === "" ? top : nameOf(folder));

/** What to ask before a deletion. Files alone need no question, because an undo brings them back. */
export const deletionQuestion = (entries: ReadonlyArray<FileEntry>): FileQuestion | null =>
  entries.every(({ kind }) => kind === "file")
    ? null
    : {
        title: `Delete ${entries.length === 1 ? "the folder " : ""}${named(entries)}?`,
        message: `Everything in ${entries.length === 1 ? "it" : "them"} goes to the trash, and you can restore it for ${FORK_TRASH_DAYS} days.`,
      };

/** `isInTrash`: otherwise the trash cannot take them, as on a full disk. */
export const forGoodQuestion = (
  entries: ReadonlyArray<FileEntry>,
  isInTrash: boolean,
): FileQuestion => {
  const [They, they] = entries.length === 1 ? ["It", "it"] : ["They", "they"];
  return {
    title: `Delete ${named(entries)} for good?`,
    message: `${isInTrash ? They : `${They} cannot go to the trash here, so ${they}`} cannot be restored after that.`,
  };
};

export const deletingText = (entries: ReadonlyArray<FileEntry>) => `Deleting ${named(entries)}…`;
export const deletedFilesText = (entries: ReadonlyArray<FileEntry>) => `Deleted ${named(entries)}`;

export const NAME_HINT =
  "A path such as drafts/notes.md works too, and makes the folders it needs.";
export const MOVE_HINT = "A path such as ../drafts/ moves it there.";

const listed = (lines: ReadonlyArray<string>) =>
  [
    ...lines.slice(0, LISTED),
    ...(lines.length > LISTED ? [`and ${lines.length - LISTED} more`] : []),
  ].join("\n");

/** Each entry that stayed as it was, with the reason. */
export const failuresText = (
  failed: ReadonlyArray<{ readonly path: string; readonly message: string }>,
) => {
  const reasons = new Set(failed.map(({ message }) => message));
  // A reason that names no file is the same for all of them.
  return listed(
    [...reasons].flatMap((reason) => {
      const same = failed.filter(({ message }) => message === reason);
      return same.length === 1 || reasons.size === 1 ? [reason] : [`${reason} (${same.length})`];
    }),
  );
};

export interface UploadPlace {
  /** What the app calls the top folder. */
  readonly name: string;
  /** The folder that the person chose, "" for the top. */
  readonly folder: string;
}

const uploaded = (paths: ReadonlyArray<string>) =>
  paths.length === 1 && paths[0] !== undefined ? quoted(paths[0]) : files(paths.length);

export const uploadTitle = (paths: ReadonlyArray<string>, { name, folder }: UploadPlace) =>
  `Uploading ${uploaded(paths)} to ${folderName(folder, name)}`;

export const uploadProgressText = ({ bytes, bytesDone, isBroken }: UploadProgress) =>
  isBroken
    ? "The connection broke. The upload continues by itself."
    : `${formatBytes(bytesDone)} of ${formatBytes(bytes)}`;

export const GIT_LEFT_OUT = "“.git” was left out. Only Git itself writes there.";

/** What to say when an upload is over. */
export const uploadOverText = (
  { done, failed }: UploadResult,
  { name, folder }: UploadPlace,
  hasGit: boolean,
) => {
  const details = [
    ...(failed.length === 0 ? [] : [failuresText(failed)]),
    ...(hasGit ? [GIT_LEFT_OUT] : []),
  ];
  const title =
    failed.length === 0
      ? `Uploaded ${uploaded(done)} to ${folderName(folder, name)}`
      : done.length === 0 && failed.length === 1
        ? `${uploaded(failed.map(({ path }) => path))} was not uploaded`
        : `${failed.length} of ${files(done.length + failed.length)} not uploaded`;
  return { title, detail: details.length === 0 ? null : details.join("\n") };
};

export const takenQuestion = (
  taken: ReadonlyArray<string>,
  { name, folder }: UploadPlace,
): FileQuestion => ({
  title:
    taken.length === 1 && taken[0] !== undefined
      ? `${quoted(taken[0])} is already in ${folderName(folder, name)}`
      : `${files(taken.length)} are already in ${folderName(folder, name)}`,
  message: `Replacing puts the old ${taken.length === 1 ? "file" : "files"} into the trash, and you can restore ${taken.length === 1 ? "it" : "them"} for ${FORK_TRASH_DAYS} days.`,
});

export const deletedFileTerms = (
  { deletedAt, endsAt }: ForkDeletedFile,
  now: number,
  ago: (iso: string) => string,
) => `Deleted ${ago(deletedAt)} · ${timeLeft(endsAt, now)}`;

/** Says where it is, because another file can have the old name by now. */
export const restoredFileText = (path: string) =>
  `“${fileBasename(path)}” is back in ${fileBasename(folderOf(path))}`;

/** The deleted files of several machines in one list, the last one first. */
export const deletedFiles = (machines: ReadonlyArray<TrashMachine>) =>
  machines
    .flatMap((machine) => (machine.files ?? []).map((file) => ({ machine, file })))
    .sort((a, b) => Date.parse(b.file.deletedAt) - Date.parse(a.file.deletedAt));
