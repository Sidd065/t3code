/** What a person can do with a file or a folder of a machine. */
import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { leadingBoundary } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { FilesRoot } from "@t3tools/client-runtime/fork/fileCalls";
import { type FileEntry, nameOf } from "@t3tools/client-runtime/fork/files";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import * as Atom from "effect/reactivity/Atom";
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
import { FileSelectionBar, useSelection } from "./FileSelection";
import { AppText as Text } from "../components/ui/AppText";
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
export function useTerminalHere(environmentId: FilePanel["environmentId"] | null) {
  const navigation = useNavigation();
  const allowed = useAtomValue(
    environmentId === null ? noTerminal : forkMachines.createTerminal.permissionAtom(environmentId),
  );
  const level = useAtomValue(
    environmentId === null ? noLevel : forkMachines.levelAtom(environmentId),
  );
  return (cwd: string): readonly Item[] =>
    Platform.OS === "android" && allowed && environmentId && level >= 7
      ? [
          {
            id: "terminal-here",
            title: "Open terminal here",
            icon: "terminal",
            onPress: () => navigation.navigate("Terminals", { environmentId, cwd }),
          },
        ]
      : [];
}
const noTerminal = Atom.make(false);
const noLevel = Atom.make(0);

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

export const chatItems = (
  panel: FilePanel,
  path: string,
  paths: readonly string[] = [path],
): ReadonlyArray<Item> => {
  const { environmentId, threadId, workspace, cwd } = panel;
  if (threadId === null) return [];
  const add = () => {
    const link = paths
      .map((path) => {
        const file = cwd === workspace ? path : absolute(panel, path);
        return serializeComposerFileLink(
          projectPanelPath(pathInWorkspace(workspace, file) ?? file),
        );
      })
      .join(" ");
    const draftKey = scopedThreadKey(environmentId, threadId);
    const target = captureComposerDraftInsertion(draftKey);
    insertComposerDraftText(
      draftKey,
      `${leadingBoundary(target.text, target.start)}${link} `,
      target,
    );
    const title =
      paths.length > 1
        ? paths.length + " items added to your message"
        : `“${nameOf(path)}” is in your message`;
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

export const copyItems = (panel: FilePanel, path: string): readonly Item[] => {
  const hostPath = absolute(panel, path);
  const relative = pathInWorkspace(panel.workspace, hostPath);
  return [
    {
      id: "fork-copy-path",
      title: Platform.OS === "android" ? "Copy absolute path" : "Copy path",
      icon: "doc.on.doc",
      onPress: () => {
        const text = Platform.OS === "android" ? hostPath : path;
        return copyTextWithHaptic(formatFilePathForClipboard(text, hostPath));
      },
    },
    ...(Platform.OS === "android" && relative !== null
      ? [
          {
            id: "fork-relative",
            title: "Copy project-relative path",
            icon: "doc.on.doc",
            onPress: () => copyTextWithHaptic(formatFilePathForClipboard(relative, hostPath)),
          },
        ]
      : []),
  ];
};

export function SelectionBar({ panel }: { panel: FilePanel }) {
  const change =
    useAtomValue(forkMachines.canChangeFilesAtom(panel.environmentId)) && isInWorkspace(panel);
  return (
    <FileSelectionBar
      panel={panel}
      change={change}
      add={(paths) => chatItems(panel, "", paths)[0]?.onPress()}
    />
  );
}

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

type Row = ReactElement<PressableProps>;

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
  const terminalHere = useTerminalHere(panel.environmentId);
  const [selection, set] = useSelection(panel);
  const full = absolute(panel, path);
  const entry = { path: full, kind };
  const selectable =
    Platform.OS === "android" && panel.workspace.startsWith("/") && !selection.busy;
  if (selectable && selection.kind === "select" && selection.entries.length) {
    const selected = selection.entries.some((e) => e.path === full);
    const toggle = () =>
      set({
        kind: "select",
        entries: selected
          ? selection.entries.filter((e) => e.path !== full)
          : [...selection.entries, entry],
      });
    return cloneElement(
      row,
      {
        onPressIn: () => {},
        onPress: toggle,
        accessibilityRole: "checkbox",
        accessibilityState: { checked: selected },
      },
      <Text className="text-foreground text-lg">{selected ? "☑" : "☐"}</Text>,
      typeof row.props.children === "function" ? null : row.props.children,
    );
  }
  const items = [
    ...(selectable
      ? [
          {
            id: "fork-select",
            title: "Select items",
            icon: "checkmark.circle",
            onPress: () => set({ kind: "select", entries: [entry] }),
          },
        ]
      : []),
    ...(isFolder && isInWorkspace(panel) ? terminalHere(full) : []),
    ...(canChange && isFolder ? addItems(panel, path) : []),
    ...chatItems(panel, path),
    ...(isFolder ? [] : takeItems(panel, path)),
    ...copyItems(panel, path),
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
