/** What a person does with the files of a machine: the same steps, questions and notices on every device. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkFileKind } from "@t3tools/contracts/fork/files";
import { fileBasename } from "@t3tools/shared/path";
import * as Atom from "effect/reactivity/Atom";

import { callWith, type FilesApp, type FilesRoot } from "./fileCalls.ts";
import {
  deletedFilesText,
  deletionQuestion,
  failuresText,
  type FileEntry,
  folderName,
  folderOf,
  forGoodQuestion,
  MOVE_HINT,
  NAME_HINT,
  placeOf,
} from "./files.ts";
import { createUploads } from "./uploads.ts";

const NO_NAME = "Type a name.";

export interface FileChanges {
  /** Goes up with each change on a machine, so that its file panels read their folders again. */
  readonly count: number;
  /** The folder in which something new lies. A panel with the same `cwd` opens it. */
  readonly place: { readonly cwd: string; readonly folder: string } | null;
}

export function createFileActions(app: FilesApp) {
  const { registry, commands, tell } = app;
  const call = callWith(registry);
  const changesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<FileChanges>({ count: 0, place: null }).pipe(
      Atom.keepAlive,
      Atom.withLabel(`fork:file-changes:${environmentId}`),
    ),
  );
  const changed = (environmentId: EnvironmentId, place: FileChanges["place"] = null) =>
    registry.update(changesAtom(environmentId), ({ count }) => ({ count: count + 1, place }));
  const hasNew = ({ environmentId, cwd }: FilesRoot, folder: string) =>
    changed(environmentId, { cwd, folder });

  /** `onDone` gets the path of what is there now. */
  const create = (
    root: FilesRoot,
    kind: ForkFileKind,
    folder: string,
    onDone?: (path: string) => void,
  ) =>
    app.askForName({
      title: `New ${kind === "file" ? "file" : "folder"} in ${folderName(folder, root.name)}`,
      hint: NAME_HINT,
      name: "",
      selected: 0,
      action: "Create",
      submit: async (typed) => {
        const path = placeOf(folder, typed);
        if (path === null) return NO_NAME;
        const answer = await call(commands.createFile, root, { cwd: root.cwd, path, kind });
        if ("refused" in answer) return answer.refused;
        hasNew(root, folderOf(answer.value.path));
        onDone?.(answer.value.path);
        return null;
      },
    });

  /** `check` gives a reason to leave it where it is. */
  const rename = (
    root: FilesRoot,
    path: string,
    {
      check,
      onDone,
    }: { readonly check?: () => string | null; readonly onDone?: (to: string) => void },
  ) => {
    const name = fileBasename(path);
    const ending = name.lastIndexOf(".");
    app.askForName({
      title: `Rename “${name}”`,
      hint: MOVE_HINT,
      name,
      // Names mostly change in front of the ending.
      selected: ending > 0 ? ending : name.length,
      action: "Rename",
      submit: async (typed) => {
        const to = placeOf(folderOf(path), typed, name);
        if (to === null) return NO_NAME;
        const reason = check?.() ?? null;
        if (reason !== null) return reason;
        const answer = await call(commands.moveFile, root, { cwd: root.cwd, path, to });
        if ("refused" in answer) return answer.refused;
        hasNew(root, folderOf(answer.value.path));
        onDone?.(answer.value.path);
        return null;
      },
    });
  };

  const restore = async (root: FilesRoot, ids: ReadonlyArray<string>) => {
    const answer = await call(commands.restoreFiles, root, { ids });
    if ("refused" in answer) tell({ title: "Not restored", detail: answer.refused, isError: true });
    changed(root.environmentId);
  };

  /** Gives the entries that are gone, so that an app can close them. */
  const remove = async (
    root: FilesRoot,
    entries: ReadonlyArray<FileEntry>,
    forGood?: true,
  ): Promise<ReadonlyArray<FileEntry>> => {
    const question = forGood ? forGoodQuestion(entries, false) : deletionQuestion(entries);
    if (question !== null && !(await app.confirm(question))) return [];
    const answer = await call(commands.deleteFiles, root, {
      cwd: root.cwd,
      paths: entries.map(({ path }) => path),
      ...(forGood ? { forGood } : {}),
    });
    if ("refused" in answer) {
      tell({ title: "Not deleted", detail: answer.refused, isError: true });
      return [];
    }
    changed(root.environmentId);
    const { ids, withoutTrash, failed } = answer.value;
    const stays = new Set([...withoutTrash, ...failed.map(({ path }) => path)]);
    const gone = entries.filter(({ path }) => !stays.has(path));
    if (gone.length > 0) {
      const undo = ids.length === 0 ? {} : { undo: () => void restore(root, ids) };
      tell({ title: deletedFilesText(gone), detail: null, isError: false, ...undo });
    }
    if (failed.length > 0) {
      tell({ title: "Not deleted", detail: failuresText(failed), isError: true });
    }
    const others = entries.filter(({ path }) => withoutTrash.includes(path));
    return others.length === 0 ? gone : [...gone, ...(await remove(root, others, true))];
  };

  return {
    changesAtom,
    /** For changes that were made elsewhere in the app. */
    changed,
    create,
    rename,
    remove,
    ...createUploads(app, hasNew),
  } as const;
}
