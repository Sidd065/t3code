/** Keeps open tabs in step with the files that somebody makes, renames or deletes. */
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { FileNews, FilesRoot } from "@t3tools/client-runtime/fork/fileCalls";
import { isIn, movedPath } from "@t3tools/client-runtime/fork/files";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { fileBasename } from "@t3tools/shared/path";

import { unsavedProjectFiles } from "../components/files/projectFilesQueryState";
import { type RightPanelSurface, rightPanelHostRef, useRightPanelStore } from "../rightPanelStore";
import { readProject, readThreadShell } from "../state/entities";

const keyOf = (thread: ScopedThreadRef) => scopedThreadKey(rightPanelHostRef(thread));
/** Null for a tab that shows something else than a file of the project. */
const pathOf = (surface: RightPanelSurface) =>
  surface.kind === "file" && surface.attachment === undefined
    ? projectEntryPath(surface.relativePath)
    : null;

/** What stands in the way of a change: T3 Code would save the text under the old name again. */
export function unsavedText({ environmentId, cwd }: FilesRoot, entryPath: string) {
  const unsaved = unsavedProjectFiles(environmentId, cwd)
    .map(projectEntryPath)
    .find((path) => isIn(path, entryPath));
  return unsaved === undefined
    ? null
    : `“${fileBasename(unsaved)}” has changes that are not saved yet.`;
}

/** In the thread where the person made the file, also when another one is in front by now. */
export const openTab = (thread: ScopedThreadRef, path: string) =>
  useRightPanelStore.getState().openFile(thread, projectPanelPath(path), undefined, "kept");

const worksIn = ({ environmentId, cwd }: FilesRoot, key: string) => {
  const ref = parseScopedThreadKey(key);
  const thread = ref?.environmentId === environmentId ? readThreadShell(ref) : null;
  if (thread === null) return false;
  const { worktreePath, projectId } = thread;
  return (worktreePath ?? readProject({ environmentId, projectId })?.workspaceRoot) === cwd;
};

/** In all threads that show this folder. */
export function moveTabs(
  root: FilesRoot,
  thread: ScopedThreadRef,
  moved: NonNullable<FileNews["moved"]>,
) {
  useRightPanelStore.setState(({ byThreadKey }) => {
    const changed = Object.entries(byThreadKey).flatMap(([key, panel]) => {
      const newIds = new Map<string, string>();
      const surfaces = panel.surfaces.map((surface): RightPanelSurface => {
        const path = pathOf(surface);
        const to = path === null ? null : movedPath(path, moved);
        if (to === null || surface.kind !== "file") return surface;
        const relativePath = projectPanelPath(to);
        const id = `file:${relativePath}` as const;
        newIds.set(surface.id, id);
        return { ...surface, id, relativePath };
      });
      if (newIds.size === 0 || (key !== keyOf(thread) && !worksIn(root, key))) return [];
      const activeSurfaceId = newIds.get(panel.activeSurfaceId ?? "") ?? panel.activeSurfaceId;
      // A tab of a file that had the new name before shows the same file now.
      const own = [...new Map(surfaces.map((surface) => [surface.id, surface])).values()];
      return [[key, { ...panel, surfaces: own, activeSurfaceId }] as const];
    });
    return changed.length === 0
      ? {}
      : { byThreadKey: { ...byThreadKey, ...Object.fromEntries(changed) } };
  });
}

export function closeTabs(thread: ScopedThreadRef, entryPaths: ReadonlyArray<string>) {
  const { openFile, closeSurfaces, byThreadKey } = useRightPanelStore.getState();
  const panel = byThreadKey[keyOf(thread)];
  const ids = (panel?.surfaces ?? [])
    .filter((surface) => {
      const path = pathOf(surface);
      return path !== null && entryPaths.some((entryPath) => isIn(path, entryPath));
    })
    .map(({ id }) => id);
  // The tree that the person works in belongs to the tab that is in front.
  if (ids.some((id) => id === panel?.activeSurfaceId)) openFile(thread, ".");
  closeSurfaces(thread, ids);
}
