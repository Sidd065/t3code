import { useAtomValue } from "@effect/atom-react";
import type { FileTree } from "@pierre/trees";
import type { FileNews, FilesRoot } from "@t3tools/client-runtime/fork/fileCalls";
import {
  type FileEntry,
  folderName,
  folderOf,
  foldersToOpen,
} from "@t3tools/client-runtime/fork/files";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ForkFileKind } from "@t3tools/contracts/fork/files";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { FilePlusIcon, FolderPlusIcon, FolderUpIcon, PlusIcon, UploadIcon } from "lucide-react";
import { type DragEvent, useEffect, useEffectEvent, useState } from "react";

import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { toastManager } from "../components/ui/toast";
import { isHTMLElementOfAnyWindow } from "../lib/ownerWindow";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { fileActions } from "./fileActions";
import { tellBusy } from "./fileNotices";
import { closeTabs, moveTabs, openTab, unsavedText } from "./fileTabs";
import { droppedFiles, pickFiles } from "./pickedFiles";
import { forkMachines } from "./state";

interface FilePanel extends FilesRoot {
  /** None for a folder that belongs to no project. Nothing in it is changed from here. */
  readonly thread: ScopedThreadRef | undefined;
  /** The window that shows it. */
  readonly view: Window;
  readonly base?: string;
}

function changesTo(
  { environmentId, cwd, name: top, view, base = "" }: FilePanel,
  thread: ScopedThreadRef,
) {
  const root = { environmentId, cwd, name: top };

  const create = (kind: ForkFileKind, folder: string) =>
    fileActions.create(root, kind, folder, (path) => {
      if (kind === "file") openTab(thread, path);
    });

  const rename = ({ path }: FileEntry) =>
    fileActions.rename(root, path, {
      check: () => unsavedText(root, path),
      onDone: (to) => moveTabs(root, thread, { from: path, to }),
    });

  const remove = async (entries: ReadonlyArray<FileEntry>) => {
    const unsaved = entries.map(({ path }) => unsavedText(root, path)).find(Boolean);
    if (unsaved) {
      toastManager.add({ type: "error", title: "Not deleted", description: unsaved });
      return;
    }
    const gone = await fileActions.remove(root, entries);
    closeTabs(
      thread,
      gone.map(({ path }) => path),
    );
  };

  const drop = async (folder: string, dropped: DataTransfer) => {
    const endBusy = tellBusy("Reading the files…");
    const picked = await droppedFiles(dropped);
    endBusy();
    await fileActions.upload(root, folder, picked);
  };
  const pick = (kind: "files" | "folder", folder: string) => {
    const show = () =>
      pickFiles(kind, view, (picked) => void fileActions.upload(root, folder, picked));
    // A browser only opens its window for files soon after a click in the page.
    if (view.navigator.userActivation?.isActive !== false) return show();
    const notice = toastManager.add({
      type: "info",
      title: `Choose the files for ${folderName(folder, top)}`,
      actionProps: {
        children: "Choose",
        onClick: () => {
          toastManager.close(notice);
          show();
        },
      },
    });
  };
  const resolve = (path: string) => (!base ? path : !path ? base : base + "/" + path);
  const resolveEntry = (entry: FileEntry) => ({ ...entry, path: resolve(entry.path) });
  return {
    create: (kind: ForkFileKind, folder: string) => create(kind, resolve(folder)),
    rename: (entry: FileEntry) => rename(resolveEntry(entry)),
    remove: (entries: ReadonlyArray<FileEntry>) => remove(entries.map(resolveEntry)),
    drop: (folder: string, files: DataTransfer) => drop(resolve(folder), files),
    pick: (kind: "files" | "folder", folder: string) => pick(kind, resolve(folder)),
  };
}

function AddFiles({ changes }: { readonly changes: ReturnType<typeof changesTo> }) {
  const { create, pick } = changes;
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<Button size="icon-xs" variant="ghost" aria-label="New or upload" />}
          />
        }
        label="New or upload"
      >
        <PlusIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => create("file", "")}>
          <FilePlusIcon />
          New file…
        </MenuItem>
        <MenuItem onClick={() => create("directory", "")}>
          <FolderPlusIcon />
          New folder…
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => pick("files", "")}>
          <UploadIcon />
          Upload files…
        </MenuItem>
        <MenuItem onClick={() => pick("folder", "")}>
          <FolderUpIcon />
          Upload a folder…
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The row under the pointer lies in the shadow of the tree, so its attributes tell the folder. */
const folderUnder = ({ nativeEvent }: DragEvent) => {
  for (const node of nativeEvent.composedPath()) {
    const path = isHTMLElementOfAnyWindow(node) ? node.getAttribute("data-item-path") : null;
    if (path !== null) return path.endsWith("/") ? path.slice(0, -1) : folderOf(path);
  }
  return "";
};
const bringsFiles = ({ dataTransfer }: DragEvent) => dataTransfer.types.includes("Files");

/** What the menu of an entry offers besides T3 Code's own items. */
export function fileMenu(
  panel: FilePanel,
  entry: FileEntry,
  selectedFiles: ReadonlyArray<string>,
): {
  readonly items: ReadonlyArray<ContextMenuItem>;
  /** False for an item of T3 Code. */
  readonly run: (clicked: string) => boolean;
} {
  const { path, kind } = entry;
  const { environmentId, thread } = panel;
  const canChange = appAtomRegistry.get(forkMachines.canChangeFilesAtom(environmentId));
  if (!canChange || thread === undefined) return { items: [], run: () => false };
  const { create, rename, remove, pick } = changesTo(panel, thread);
  const selected = selectedFiles.includes(path)
    ? selectedFiles.map((file): FileEntry => ({ path: file, kind: "file" }))
    : [entry];
  return {
    items: [
      ...(kind === "directory"
        ? [
            { id: "fork-new-file", label: "New file…", separatorBefore: true },
            { id: "fork-new-folder", label: "New folder…" },
            { id: "fork-upload", label: "Upload files…" },
            { id: "fork-upload-folder", label: "Upload a folder…" },
          ]
        : []),
      ...(selected.length > 1
        ? []
        : [{ id: "fork-rename", label: "Rename…", separatorBefore: true }]),
      {
        id: "fork-delete",
        label: selected.length > 1 ? `Delete ${selected.length} files` : "Delete",
        destructive: true,
        separatorBefore: selected.length > 1,
      },
    ],
    run: (clicked) => {
      if (clicked === "fork-new-file") create("file", path);
      else if (clicked === "fork-new-folder") create("directory", path);
      else if (clicked === "fork-upload") pick("files", path);
      else if (clicked === "fork-upload-folder") pick("folder", path);
      else if (clicked === "fork-rename") rename(entry);
      else if (clicked === "fork-delete") void remove(selected);
      else return false;
      return true;
    },
  };
}

/** Goes on with each change of a person, so that files and folders are read again as after an agent's. */
export function useFilesRevision(environmentId: EnvironmentId, workspaceMutationId: string | null) {
  const { count } = useAtomValue(fileActions.changesAtom(environmentId));
  return count === 0 ? workspaceMutationId : `${workspaceMutationId ?? ""}:${count}`;
}

/**
 * Shows what is new in the tree, and keeps folders open that got another path. The tree writes a "/"
 * behind its folders, and it opens those in `waiting` as soon as they are listed.
 */
export function openFolders(
  news: FileNews,
  tree: FileTree,
  open: ReadonlySet<string>,
  waiting: Set<string>,
): void {
  const openBefore = [...open].map((path) => path.slice(0, -1));
  for (const folder of foldersToOpen(news, openBefore)) {
    const item = tree.getItem(`${folder}/`);
    if (item && "expand" in item) item.expand();
    else waiting.add(`${folder}/`);
  }
}

/** What the file panel of a machine that takes changes shows besides T3 Code's own. */
export function useFileChanges(panel: FilePanel, onNews: (news: FileNews) => void) {
  const { environmentId, cwd, name, thread } = panel;
  const canChange = useAtomValue(forkMachines.canChangeFilesAtom(environmentId));
  const { count, news } = useAtomValue(fileActions.changesAtom(environmentId));
  const [countBefore] = useState(count);
  const [target, setTarget] = useState<string | null>(null);
  const changes = canChange && thread !== undefined ? changesTo(panel, thread) : null;
  const showNews = useEffectEvent(() => {
    if (news?.cwd !== cwd || !thread) return;
    if (!panel.base) return onNews(news);
    const prefix = panel.base + "/";
    if (news.folder !== panel.base && !news.folder.startsWith(prefix)) return;
    const { moved, folder, paths } = news;
    const relative = (path: string) => path.slice(prefix.length);
    onNews({
      cwd,
      folder: relative(folder),
      paths: paths.filter((path) => path.startsWith(prefix)).map(relative),
      ...(moved?.from.startsWith(prefix) && moved.to.startsWith(prefix)
        ? { moved: { from: relative(moved.from), to: relative(moved.to) } }
        : {}),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tree is a model of its own, and has to open the folder in which something new lies
  useEffect(() => {
    if (count !== countBefore) showNews();
  }, [count, countBefore]);

  return {
    addButton: changes === null ? null : <AddFiles changes={changes} />,
    dropZone:
      changes === null
        ? {}
        : {
            onDragOver: (event: DragEvent) => {
              if (!bringsFiles(event)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
              setTarget(folderUnder(event));
            },
            onDragLeave: (event: DragEvent) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              setTarget(null);
            },
            onDrop: (event: DragEvent) => {
              if (!bringsFiles(event)) return;
              event.preventDefault();
              setTarget(null);
              void changes.drop(folderUnder(event), event.dataTransfer);
            },
          },
    dropSign:
      target === null ? null : (
        <div className="pointer-events-none absolute inset-1.5 z-30 flex items-end justify-center rounded-lg pb-4 ring-2 ring-primary/70 ring-inset">
          <div
            role="status"
            className="flex max-w-full items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-3 py-1.5 text-xs font-medium shadow-lg"
          >
            <UploadIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
            <span className="truncate">Upload to {folderName(target, name)}</span>
          </div>
        </div>
      ),
  };
}
