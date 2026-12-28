// oxlint-disable effecttsgo/node-builtin-import -- A link is changed as a link, and Effect's FileSystem follows links.
/** Where on the disk an entry of a workspace is, and what nobody may change from the apps. */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { errnoOf, failure, isThere } from "./machineTrash.ts";

export const isWithin = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

export const realPathOr = (path: string) =>
  NodeFSP.realpath(path).catch(() => NodePath.resolve(path));

/**
 * The entry with its folder as it is on the disk, or null where a link leads out of the workspace.
 * The entry itself is not followed. Folders that are missing count as being made.
 */
export async function placeOf(cwd: string, relativePath: string): Promise<string | null> {
  const root = await NodeFSP.realpath(cwd);
  const parts = relativePath.split("/");
  const name = parts.pop() ?? "";
  let depth = parts.length;
  while (depth > 0 && !(await isThere(NodePath.join(root, ...parts.slice(0, depth))))) depth -= 1;
  const present = await NodeFSP.realpath(NodePath.join(root, ...parts.slice(0, depth)));
  if (!isWithin(present, root)) return null;
  return NodePath.join(present, ...parts.slice(depth), name);
}

/** Git runs what lies in its folder, so nothing in there is changed, as in T3 Code's own editor. */
export async function isOfGit(path: string): Promise<boolean> {
  if (path.split("/").some((part) => part.toLowerCase() === ".git")) return true;
  for (let folder = NodePath.dirname(path); ; folder = NodePath.dirname(folder)) {
    const has = (name: string) => isThere(NodePath.join(folder, name));
    // A repository without a working copy has no folder called ".git".
    if ((await has("HEAD")) && (await has("objects")) && (await has("refs"))) return true;
    if (folder === NodePath.dirname(folder) || (await has(".git"))) return false;
  }
}

/** Fails where nobody can put a file into the folder, or make the folder first. */
export async function checkWritable(folder: string): Promise<void> {
  let present = folder;
  while (!(await isThere(present))) present = NodePath.dirname(present);
  if (!(await NodeFSP.stat(present)).isDirectory()) throw failure("ENOTDIR");
  await NodeFSP.access(present, NodeFSP.constants.W_OK | NodeFSP.constants.X_OK);
}

/** Puts a finished file into its place, where no other one is. */
export async function moveInto(part: string, target: string): Promise<void> {
  try {
    await NodeFSP.rename(part, target);
  } catch (cause) {
    if (errnoOf(cause) !== "EXDEV") throw cause;
    // Beside the target first, so that nobody ever sees half of the file under its name.
    const beside = NodePath.join(NodePath.dirname(target), `.${NodePath.basename(part)}.part`);
    try {
      await NodeFSP.copyFile(part, beside);
      // That can take minutes, and an agent may have written the same file meanwhile.
      if (await isThere(target)) throw failure("EEXIST");
      await NodeFSP.rename(beside, target);
    } finally {
      await NodeFSP.rm(beside, { force: true });
    }
    await NodeFSP.rm(part, { force: true });
  }
}
