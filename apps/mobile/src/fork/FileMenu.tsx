/** What a person can do with a file or a folder of a machine. */
import { useAtomValue } from "@effect/atom-react";
import { leadingBoundary } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { FilesRoot } from "@t3tools/client-runtime/fork/fileCalls";
import { type FileEntry, nameOf } from "@t3tools/client-runtime/fork/files";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { cloneElement, type ReactElement, useState } from "react";
import { Platform, type PressableProps } from "react-native";

import type { AppBarMenuItem } from "../components/ui/AppBar.types";
import { Menu } from "../components/ui/Menu";
import { findAppBarMenuItem, menuActionsFromAppBarItems } from "../components/ui/menuActionItems";
import {
  isAbsolutePath,
  resolveWorkspaceFilePath,
  resolveWorkspaceRelativeFilePath,
} from "../features/files/filePath";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { scopedThreadKey } from "../lib/scopedEntities";
import {
  captureComposerDraftInsertion,
  insertComposerDraftText,
} from "../state/use-composer-drafts";
import { fileActions, tellAboutFile } from "./fileActions";
import { canDownload, downloadFile, shareFile } from "./filesOnPhone";
import { forkMachines } from "./machines";
import { pickFiles } from "./pickedFiles";

export interface FilePanel extends FilesRoot {
  readonly threadId: ThreadId | null;
  /** The folder in which the thread works. A page can show another one. */
  readonly workspace: string;
}

type Item = Extract<AppBarMenuItem, { readonly onPress: () => void }> & { readonly icon: string };

export const isInWorkspace = ({ cwd, workspace }: Pick<FilePanel, "cwd" | "workspace">) =>
  cwd === workspace || resolveWorkspaceRelativeFilePath(workspace, cwd) !== null;

/**
 * Null for a file elsewhere. A path that is already below the workspace stays as it is, because T3
 * Code's own function takes a backslash in a name for a folder.
 */
export const pathInWorkspace = (workspace: string, path: string) =>
  isAbsolutePath(path) || path.startsWith("~/")
    ? resolveWorkspaceRelativeFilePath(workspace, path)
    : projectEntryPath(path);

/** What can come into a folder, "" for the top one. */
export const addItems = (root: FilesRoot, folder: string): ReadonlyArray<Item> => [
  {
    id: "fork-new-file",
    title: "New file…",
    icon: "doc",
    onPress: () => fileActions.create(root, "file", folder),
  },
  {
    id: "fork-new-folder",
    title: "New folder…",
    icon: "folder.badge.plus",
    onPress: () => fileActions.create(root, "directory", folder),
  },
  {
    id: "fork-upload",
    title: "Upload files…",
    icon: "tray.and.arrow.up",
    onPress: () => void pickFiles("files", (files) => fileActions.upload(root, folder, files)),
  },
  {
    id: "fork-upload-media",
    title: "Upload from gallery…",
    icon: "photo",
    onPress: () => void pickFiles("media", (files) => fileActions.upload(root, folder, files)),
  },
];

const absolute = ({ cwd }: FilePanel, path: string) => resolveWorkspaceFilePath(cwd, path);

export const chatItems = (panel: FilePanel, path: string): ReadonlyArray<Item> => {
  const { environmentId, threadId, workspace, cwd } = panel;
  if (threadId === null) return [];
  const add = () => {
    const file = cwd === workspace ? path : absolute(panel, path);
    const link = serializeComposerFileLink(
      projectPanelPath(pathInWorkspace(workspace, file) ?? file),
    );
    const draftKey = scopedThreadKey(environmentId, threadId);
    const target = captureComposerDraftInsertion(draftKey);
    insertComposerDraftText(
      draftKey,
      `${leadingBoundary(target.text, target.start)}${link} `,
      target,
    );
    const title = `“${nameOf(path)}” is in your message`;
    tellAboutFile({ title, detail: null, isError: false });
  };
  return [{ id: "fork-add-to-chat", title: "Add to chat", icon: "text.bubble", onPress: add }];
};

/** From the machine to the phone. */
export const takeItems = (panel: FilePanel, path: string): ReadonlyArray<Item> => {
  const { environmentId, threadId, workspace } = panel;
  const file = { environmentId, threadId, workspace, path: absolute(panel, path) };
  return [
    ...(canDownload
      ? [
          {
            id: "fork-download",
            title: "Download",
            icon: "tray.and.arrow.down",
            onPress: () => void downloadFile(file),
          },
        ]
      : []),
    {
      id: "fork-share",
      title: "Share…",
      icon: "square.and.arrow.up",
      onPress: () => void shareFile(file),
    },
  ];
};

const copyItem = (panel: FilePanel, path: string, isFolder: boolean): Item => ({
  id: "fork-copy-path",
  title: "Copy path",
  icon: "doc.on.doc",
  onPress: () => {
    const hostPath = absolute(panel, path);
    const text = isFolder && Platform.OS === "android" ? hostPath : path;
    return copyTextWithHaptic(formatFilePathForClipboard(text, hostPath));
  },
});

export const changeItems = (
  root: FilesRoot,
  entry: FileEntry,
  onDeleted?: () => void,
): ReadonlyArray<Item> => [
  {
    id: "fork-rename",
    title: "Rename…",
    icon: "pencil",
    onPress: () => fileActions.rename(root, entry.path),
  },
  {
    id: "fork-delete",
    title: "Delete",
    icon: "trash",
    destructive: true,
    onPress: () =>
      void fileActions.remove(root, [entry]).then((gone) => {
        if (gone.length > 0) onDeleted?.();
      }),
  },
];

type Row = ReactElement<Pick<PressableProps, "onPressIn">>;

function RowMenu({
  panel,
  path,
  kind,
  children: row,
}: FileEntry & { readonly panel: FilePanel; readonly children: Row }) {
  const [pressedPath, setPressedPath] = useState<string | null>(null);
  const [menuCount, setMenuCount] = useState(0);
  // The list uses a row again for another file when it changes. An open menu closes with its key,
  // or it would delete that one.
  if (pressedPath !== null && pressedPath !== path) {
    setPressedPath(null);
    setMenuCount(menuCount + 1);
  }
  const canChange =
    useAtomValue(forkMachines.canChangeFilesAtom(panel.environmentId)) && isInWorkspace(panel);
  const isFolder = kind === "directory";
  const items = [
    ...(canChange && isFolder ? addItems(panel, path) : []),
    ...chatItems(panel, path),
    ...(isFolder ? [] : takeItems(panel, path)),
    copyItem(panel, path, isFolder),
    ...(canChange ? changeItems(panel, { path, kind }) : []),
  ];
  return (
    <Menu
      key={menuCount}
      actions={menuActionsFromAppBarItems(items)}
      title={nameOf(path)}
      shouldOpenOnLongPress
      onPressAction={({ nativeEvent }) => findAppBarMenuItem(items, nativeEvent.event)?.onPress()}
    >
      {cloneElement(row, {
        onPressIn: (event) => {
          setPressedPath(path);
          row.props.onPressIn?.(event);
        },
      })}
    </Menu>
  );
}

/** Opens a menu when its row is held. */
export function FileRowMenu({
  panel,
  ...row
}: FileEntry & { readonly panel: FilePanel | undefined; readonly children: Row }) {
  return panel === undefined ? row.children : <RowMenu panel={panel} {...row} />;
}
