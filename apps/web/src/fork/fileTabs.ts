/** Keeps the open tabs of a thread in step with the files that somebody renames or deletes. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { FilesRoot } from "@t3tools/client-runtime/fork/fileCalls";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { fileBasename } from "@t3tools/shared/path";

import { getUnsavedProjectFile } from "../components/files/projectFilesQueryState";
import { type RightPanelSurface, rightPanelHostRef, useRightPanelStore } from "../rightPanelStore";

const stateKey = (thread: ScopedThreadRef) => scopedThreadKey(rightPanelHostRef(thread));
/** Null for a tab that shows something else than this entry or a file below it. */
const pathBelow = (surface: RightPanelSurface, entryPath: string) => {
  if (surface.kind !== "file" || surface.attachment !== undefined) return null;
  const path = projectEntryPath(surface.relativePath);
  return path === entryPath || path.startsWith(`${entryPath}/`) ? path : null;
};
const surfacesOf = (thread: ScopedThreadRef) =>
  useRightPanelStore.getState().byThreadKey[stateKey(thread)]?.surfaces ?? [];

/** What stands in the way of a change: T3 Code would save the text under the old name again. */
export function unsavedText(root: FilesRoot, thread: ScopedThreadRef, entryPath: string) {
  const open = surfacesOf(thread).map((surface) => pathBelow(surface, entryPath));
  const unsaved = [entryPath, ...open].find(
    (path) => path !== null && getUnsavedProjectFile(root.environmentId, root.cwd, path) !== null,
  );
  return unsaved ? `“${fileBasename(unsaved)}” has changes that are not saved yet.` : null;
}

export function moveTabs(thread: ScopedThreadRef, from: string, to: string) {
  const key = stateKey(thread);
  useRightPanelStore.setState(({ byThreadKey }) => {
    const panel = byThreadKey[key];
    if (panel === undefined) return {};
    const newIds = new Map<string, string>();
    const moved = panel.surfaces.map((surface): RightPanelSurface => {
      const path = pathBelow(surface, from);
      if (path === null || surface.kind !== "file") return surface;
      const relativePath = projectPanelPath(to + path.slice(from.length));
      const id = `file:${relativePath}` as const;
      newIds.set(surface.id, id);
      return { ...surface, id, relativePath };
    });
    // A tab of a file that had the new name before shows the same file now.
    const surfaces = moved.filter(
      ({ id }, index) => moved.findIndex((it) => it.id === id) === index,
    );
    const activeSurfaceId = newIds.get(panel.activeSurfaceId ?? "") ?? panel.activeSurfaceId;
    return { byThreadKey: { ...byThreadKey, [key]: { ...panel, surfaces, activeSurfaceId } } };
  });
}

export function closeTabs(thread: ScopedThreadRef, entryPaths: ReadonlyArray<string>) {
  const { openFile, closeSurfaces, byThreadKey } = useRightPanelStore.getState();
  const ids = surfacesOf(thread)
    .filter((surface) => entryPaths.some((path) => pathBelow(surface, path) !== null))
    .map(({ id }) => id);
  // The tree that the person works in belongs to the tab that is in front.
  if (ids.some((id) => id === byThreadKey[stateKey(thread)]?.activeSurfaceId))
    openFile(thread, ".");
  closeSurfaces(thread, ids);
}
