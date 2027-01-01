import { Platform } from "react-native";
import { useAtomValue } from "@effect/atom-react";
import type { FileChanges } from "@t3tools/client-runtime/fork/fileActions";
import { foldersToOpen, movedPath } from "@t3tools/client-runtime/fork/files";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { fileBasename } from "@t3tools/shared/path";
import { useNavigation } from "@react-navigation/native";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useEffectEvent, useState } from "react";

import type { AppBarMenu } from "../components/ui/AppBar.types";
import { fileRoutePathSegments } from "../features/files/filePath";
import type { useFileTreeEntries } from "../features/files/useFileTreeEntries";
import { fileActions } from "./fileActions";
import {
  addItems,
  changeItems,
  copyItems,
  chatItems,
  type FilePanel,
  isInWorkspace,
  pathInWorkspace,
  takeItems,
  useTerminalHere,
} from "./FileMenu";
import { forkMachines } from "./machines";

const CANNOT_CHANGE_ATOM = Atom.make(() => false);
const NO_CHANGES_ATOM = Atom.make((): FileChanges => ({ count: 0, news: null }));

interface OfThread {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  /** The folder in which the thread works. */
  readonly workspace: string | null;
  readonly projectName: string;
}

const useCanChange = (environmentId: EnvironmentId | null) =>
  useAtomValue(
    environmentId === null ? CANNOT_CHANGE_ATOM : forkMachines.canChangeFilesAtom(environmentId),
  );

/** Calls `onChange` after each change of a person on this machine, but not for earlier ones. */
function useNews(
  environmentId: EnvironmentId | null,
  onChange: (news: FileChanges["news"]) => void,
) {
  const { count, news } = useAtomValue(
    environmentId === null ? NO_CHANGES_ATOM : fileActions.changesAtom(environmentId),
  );
  const [countBefore] = useState(count);
  const tell = useEffectEvent(() => onChange(news));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what a screen has read is state of its own, and has to be read again after a change
  useEffect(() => {
    if (count !== countBefore) tell();
  }, [count, countBefore]);
}

/** For a list of the files in `cwd`: keeps it up to date, and gives what its menus need. */
export function useFileChanges(
  {
    environmentId,
    threadId,
    workspace,
    projectName,
    cwd,
  }: OfThread & { readonly cwd: string | null },
  {
    refresh,
    expandedPaths,
    setExpandedPaths,
  }: Pick<ReturnType<typeof useFileTreeEntries>, "refresh" | "expandedPaths" | "setExpandedPaths">,
): { readonly panel?: FilePanel; readonly menus?: ReadonlyArray<AppBarMenu> } {
  const terminalHere = useTerminalHere(environmentId);
  const canChange = useCanChange(environmentId);
  useNews(environmentId, async (news) => {
    if (cwd === null) return;
    const open = news?.cwd === cwd ? foldersToOpen(news, [...expandedPaths]) : [];
    // The list closes a folder that it has not read of yet, also one with a new name.
    await refresh();
    if (open.length > 0) setExpandedPaths((before) => new Set([...before, ...open]));
  });

  if (environmentId === null || workspace === null || cwd === null) return {};
  const name = cwd === workspace ? projectName : fileBasename(cwd);
  const panel = { environmentId, threadId, workspace, cwd, name };
  if (!canChange || !isInWorkspace(panel)) return { panel };
  return {
    panel,
    menus: [
      {
        title: "New or upload",
        icon: "plus",
        items: [...addItems(panel, ""), ...terminalHere(cwd)],
      },
    ],
  };
}

/** What the page of a file offers besides T3 Code's own items. */
export function useOpenFileItems({
  environmentId,
  threadId,
  workspace,
  projectName,
  path,
  isMedia,
  onDeleted,
  onReplaced,
}: OfThread & {
  /** Below the workspace, or absolute. */
  readonly path: string | null;
  /** T3 Code itself saves and shares pictures and videos. */
  readonly isMedia: boolean;
  readonly onDeleted: () => void;
  readonly onReplaced: () => void;
}) {
  const navigation = useNavigation();
  const canChange = useCanChange(environmentId);
  const own = workspace === null || path === null ? null : pathInWorkspace(workspace, path);
  useNews(environmentId, (news) => {
    if (own === null || news === null || news.cwd !== workspace) return;
    const to = news.moved === undefined ? null : movedPath(own, news.moved);
    if (to !== null) {
      const params = { path: fileRoutePathSegments(projectPanelPath(to)), line: undefined };
      navigation.setParams(params);
    } else if (news.paths.includes(own)) onReplaced();
  });
  if (environmentId === null || workspace === null || path === null) return [];
  const panel = { environmentId, threadId, workspace, cwd: workspace, name: projectName };
  return [
    ...chatItems(panel, path),
    ...(Platform.OS === "android" ? copyItems(panel, path) : []),
    ...(isMedia ? [] : takeItems(panel, path)),
    ...(canChange && own !== null
      ? changeItems(panel, { path: own, kind: "file" }, onDeleted)
      : []),
  ].map((item) => ({ ...item, inline: false }));
}
