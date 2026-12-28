/** What a person does with the files of a machine: the same steps, questions and notices on every device. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkFileKind } from "@t3tools/contracts/fork/files";
import { fileBasename } from "@t3tools/shared/path";
import * as Atom from "effect/reactivity/Atom";

import {
  callWith,
  type FileNews,
  type FileNotice,
  type FilesApp,
  type FilesRoot,
  type Refusal,
} from "./fileCalls.ts";
import {
  deletedFilesText,
  deletingText,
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
  /** Goes up with each change on a machine, so that its files and folders are read again. */
  readonly count: number;
  readonly news: FileNews | null;
}

const refusal = (verb: string, detail: string): FileNotice => ({
  title: `Not ${verb}`,
  detail,
  isError: true,
});

export function createFileActions(app: FilesApp) {
  const { registry, commands, tell } = app;
  const call = callWith(registry);
  const changesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<FileChanges>({ count: 0, news: null }).pipe(
      Atom.keepAlive,
      Atom.withLabel(`fork:file-changes:${environmentId}`),
    ),
  );
  const changed = (environmentId: EnvironmentId, news: FileNews | null = null) =>
    registry.update(changesAtom(environmentId), ({ count }) => ({ count: count + 1, news }));
  /** The list is out of date, or it is what tells whether the machine did it. */
  const notDone = (
    { environmentId }: FilesRoot,
    verb: string,
    { refused, isUnknown }: Refusal,
  ): FileNotice => {
    changed(environmentId);
    if (!isUnknown) return refusal(verb, refused);
    const detail = `${refused} The list shows whether it is done.`;
    return { title: `Perhaps not ${verb}`, detail, isError: true };
  };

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
      doing: "Creating…",
      submit: async (typed) => {
        const path = placeOf(folder, typed);
        if (path === null) return refusal("created", NO_NAME);
        const answer = await call(commands.createFile, root, { cwd: root.cwd, path, kind });
        if ("refused" in answer) return notDone(root, "created", answer);
        const { path: made } = answer.value;
        changed(root.environmentId, { cwd: root.cwd, paths: [made], folder: folderOf(made) });
        onDone?.(made);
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
    }: { readonly check?: () => string | null; readonly onDone?: (to: string) => void } = {},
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
      doing: `Renaming “${name}”…`,
      submit: async (typed) => {
        const wanted = placeOf(folderOf(path), typed, name);
        if (wanted === null) return refusal("renamed", NO_NAME);
        const reason = check?.() ?? null;
        if (reason !== null) return refusal("renamed", reason);
        const answer = await call(commands.moveFile, root, { cwd: root.cwd, path, to: wanted });
        if ("refused" in answer) return notDone(root, "renamed", answer);
        const { path: to } = answer.value;
        const moved = { from: path, to };
        const news = { cwd: root.cwd, paths: [to], folder: folderOf(to), moved };
        changed(root.environmentId, news);
        onDone?.(to);
        return null;
      },
    });
  };

  const restore = async (root: FilesRoot, ids: ReadonlyArray<string>) => {
    const endBusy = app.tellBusy("Restoring…");
    const answer = await call(commands.restoreFiles, root, { ids });
    endBusy();
    if ("refused" in answer) return tell(notDone(root, "restored", answer));
    changed(root.environmentId);
    const { failed } = answer.value;
    if (failed.length > 0) tell(refusal("restored", failuresText(failed)));
  };

  /** Gives the entries that are gone, so that an app can close them. */
  const remove = async (
    root: FilesRoot,
    entries: ReadonlyArray<FileEntry>,
    forGood?: true,
  ): Promise<ReadonlyArray<FileEntry>> => {
    const question = forGood ? forGoodQuestion(entries, false) : deletionQuestion(entries);
    if (question !== null && !(await app.confirm(question))) return [];
    const endBusy = app.tellBusy(deletingText(entries));
    const answer = await call(commands.deleteFiles, root, {
      cwd: root.cwd,
      paths: entries.map(({ path }) => path),
      ...(forGood ? { forGood } : {}),
    });
    endBusy();
    if ("refused" in answer) {
      tell(notDone(root, "deleted", answer));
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
    if (failed.length > 0) tell(refusal("deleted", failuresText(failed)));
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
    ...createUploads(app, changed),
  } as const;
}
