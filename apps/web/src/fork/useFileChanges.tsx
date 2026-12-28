import { useAtomValue } from "@effect/atom-react";
import type { FilesRoot } from "@t3tools/client-runtime/fork/fileCalls";
import { type FileEntry, folderName, folderOf } from "@t3tools/client-runtime/fork/files";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ForkFileKind } from "@t3tools/contracts/fork/files";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { FilePlusIcon, FolderPlusIcon, FolderUpIcon, PlusIcon, UploadIcon } from "lucide-react";
import { type DragEvent, useEffect, useEffectEvent, useState } from "react";

import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { fileActions } from "./fileActions";
import { closeTabs, moveTabs, unsavedText } from "./fileTabs";
import { droppedFiles, pickFiles } from "./pickedFiles";
import { forkMachines } from "./state";

interface FilePanel extends FilesRoot {
  /** None for a folder that belongs to no project. Nothing in it is changed from here. */
  readonly thread: ScopedThreadRef | undefined;
  /** Opens a file in a tab that stays. */
  readonly open: (path: string) => void;
}

function changesTo({ environmentId, cwd, name: top, open }: FilePanel, thread: ScopedThreadRef) {
  const root = { environmentId, cwd, name: top };

  const create = (kind: ForkFileKind, folder: string) =>
    fileActions.create(root, kind, folder, (path) => {
      if (kind === "file") open(projectPanelPath(path));
    });

  const rename = ({ path }: FileEntry) =>
    fileActions.rename(root, path, {
      check: () => unsavedText(root, thread, path),
      onDone: (to) => moveTabs(thread, path, to),
    });

  const remove = async (entries: ReadonlyArray<FileEntry>) => {
    const unsaved = entries.map(({ path }) => unsavedText(root, thread, path)).find(Boolean);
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

  const upload = (folder: string, files: Parameters<typeof fileActions.upload>[2]) =>
    fileActions.upload(root, folder, files);
  const pick = (kind: "files" | "folder", folder: string) => {
    const show = () => pickFiles(kind, (files) => void upload(folder, files));
    // A browser only opens its window for files soon after a click in the page.
    if (navigator.userActivation?.isActive !== false) return show();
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
  return { create, rename, remove, upload, pick };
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
    const path = node instanceof HTMLElement ? node.getAttribute("data-item-path") : null;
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

/** What the file panel of a machine that takes changes shows besides T3 Code's own. */
export function useFileChanges(panel: FilePanel, openFolder: (folder: string) => void) {
  const { environmentId, cwd, name, thread } = panel;
  const canChange = useAtomValue(forkMachines.canChangeFilesAtom(environmentId));
  const { count, place } = useAtomValue(fileActions.changesAtom(environmentId));
  const [countBefore] = useState(count);
  const [target, setTarget] = useState<string | null>(null);
  const changes = canChange && thread !== undefined ? changesTo(panel, thread) : null;
  const showNew = useEffectEvent(() => {
    if (place?.cwd === cwd && place.folder !== "") openFolder(place.folder);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tree is a model of its own, and has to open the folder in which something new lies
  useEffect(() => {
    if (count !== countBefore) showNew();
  }, [count, countBefore]);

  return {
    /** Goes up with each change, so that the panel reads its folders again. */
    count,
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
              const folder = folderUnder(event);
              void droppedFiles(event.dataTransfer).then((files) => changes.upload(folder, files));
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
