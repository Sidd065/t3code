import { useAtomValue } from "@effect/atom-react";
import type { FileChanges } from "@t3tools/client-runtime/fork/fileActions";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { fileBasename } from "@t3tools/shared/path";
import { useNavigation } from "@react-navigation/native";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useEffectEvent, useState } from "react";

import type { AppBarMenu } from "../components/ui/AppBar.types";
import {
  fileRoutePathSegments,
  resolveWorkspaceRelativeFilePath,
} from "../features/files/filePath";
import type { useFileTreeEntries } from "../features/files/useFileTreeEntries";
import { fileActions } from "./fileActions";
import {
  addItems,
  changeItems,
  chatItems,
  type FilePanel,
  isInWorkspace,
  takeItems,
} from "./FileMenu";
import { forkMachines } from "./machines";

const CANNOT_CHANGE_ATOM = Atom.make(() => false);
const NO_CHANGES_ATOM = Atom.make((): FileChanges => ({ count: 0, place: null }));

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

/** "a/b" gives "a" and "a/b". */
const withParents = (folder: string) =>
  folder.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/"));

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
    setExpandedPaths,
  }: Pick<ReturnType<typeof useFileTreeEntries>, "refresh" | "setExpandedPaths">,
): { readonly panel?: FilePanel; readonly menus?: ReadonlyArray<AppBarMenu> } {
  const canChange = useCanChange(environmentId);
  const { count, place } = useAtomValue(
    environmentId === null ? NO_CHANGES_ATOM : fileActions.changesAtom(environmentId),
  );
  const [countBefore] = useState(count);
  const readAgain = useEffectEvent(async () => {
    if (cwd === null) return;
    // The list closes a folder that it has not read of yet.
    await refresh();
    if (place?.cwd !== cwd || place.folder === "") return;
    setExpandedPaths((before) => new Set([...before, ...withParents(place.folder)]));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the list keeps what it read, and has to read it again after a change
  useEffect(() => {
    if (count !== countBefore) void readAgain();
  }, [count, countBefore]);

  if (environmentId === null || workspace === null || cwd === null) return {};
  const name = cwd === workspace ? projectName : fileBasename(cwd);
  const panel = { environmentId, threadId, workspace, cwd, name };
  if (!canChange || !isInWorkspace(panel)) return { panel };
  return { panel, menus: [{ title: "New or upload", icon: "plus", items: addItems(panel, "") }] };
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
}: OfThread & {
  /** Below the workspace, or absolute. */
  readonly path: string | null;
  /** T3 Code itself saves and shares pictures and videos. */
  readonly isMedia: boolean;
  readonly onDeleted: () => void;
}) {
  const navigation = useNavigation();
  const canChange = useCanChange(environmentId);
  if (environmentId === null || workspace === null || path === null) return [];
  const panel = { environmentId, threadId, workspace, cwd: workspace, name: projectName };
  const own = canChange ? resolveWorkspaceRelativeFilePath(workspace, path) : null;
  const onMoved = (to: string) =>
    navigation.setParams({ path: fileRoutePathSegments(projectPanelPath(to)), line: undefined });
  return [
    ...chatItems(panel, path),
    ...(isMedia ? [] : takeItems(panel, path)),
    ...(own === null
      ? []
      : changeItems(panel, { path: own, kind: "file" }, { onMoved, onDeleted })),
  ].map((item) => ({ ...item, inline: false }));
}
