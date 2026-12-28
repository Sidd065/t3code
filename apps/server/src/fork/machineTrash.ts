// oxlint-disable effecttsgo/node-builtin-import -- A link goes to the trash as a link, and Effect's FileSystem follows links.
/**
 * The trash of this machine, laid out as freedesktop.org describes it, so a file manager shows what
 * went there: https://specifications.freedesktop.org/trash-spec/latest/
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/** Something in the trash: the file or folder, and the note that says where it was. */
export interface Trashed {
  readonly file: string;
  readonly note: string;
}

export const errnoOf = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;

export const isThere = (path: string) =>
  NodeFSP.lstat(path).then(
    () => true,
    (cause: unknown) => {
      if (errnoOf(cause) === "ENOENT" || errnoOf(cause) === "ENOTDIR") return false;
      throw cause;
    },
  );

/** The name itself, or `name (2).md` and so on where it is taken. */
export async function freeName(path: string): Promise<string> {
  const { dir, name, ext } = NodePath.parse(path);
  let candidate = path;
  for (let number = 2; await isThere(candidate); number++) {
    candidate = NodePath.join(dir, `${name} (${number})${ext}`);
  }
  return candidate;
}

const openTrash = async (root: string) => {
  for (const part of ["files", "info"]) {
    await NodeFSP.mkdir(NodePath.join(root, part), { recursive: true, mode: 0o700 });
  }
};

const diskOf = async (folder: string) => (await NodeFSP.stat(folder)).dev;

/** A file only changes its folder on its way to the trash, so each disk has a trash of its own. */
async function trashFor(folder: string, dataHome: string) {
  const root = NodePath.join(dataHome, "Trash");
  await openTrash(root);
  const disk = await diskOf(folder);
  if ((await diskOf(root)) === disk) return { root, top: null };
  let top = folder;
  while (top !== NodePath.dirname(top) && (await diskOf(NodePath.dirname(top))) === disk) {
    top = NodePath.dirname(top);
  }
  const own = NodePath.join(top, `.Trash-${process.getuid?.() ?? 0}`);
  return openTrash(own).then(
    () => ({ root: own, top }),
    // Only the administrator can write to the top folder of many disks.
    () => null,
  );
}

/** The note needs room for its ending, and a name has at most 255 bytes. */
const NAME_MAX_BYTES = 200;
const shortened = (name: string) =>
  Buffer.byteLength(name) <= NAME_MAX_BYTES
    ? name
    : Buffer.from(name)
        .subarray(0, NAME_MAX_BYTES)
        .toString()
        .replace(/\uFFFD+$/, "");

/**
 * Moves a file, folder or link to the trash. Null: its disk has none that we can write to.
 * `deletedAt` is the time on this machine's clock, such as `2026-12-28T18:40:00`.
 */
export async function moveToTrash(
  path: string,
  dataHome: string,
  deletedAt: string,
): Promise<Trashed | null> {
  const trash = await trashFor(NodePath.dirname(path), dataHome);
  if (trash === null || `${path}/`.startsWith(`${trash.root}/`)) return null;
  const origin = trash.top === null ? path : NodePath.relative(trash.top, path);
  const text = [
    "[Trash Info]",
    `Path=${origin.split("/").map(encodeURIComponent).join("/")}`,
    `DeletionDate=${deletedAt}`,
    "",
  ].join("\n");
  const { name, ext } = NodePath.parse(shortened(NodePath.basename(path)));
  for (let number = 1; ; number++) {
    const free = number === 1 ? `${name}${ext}` : `${name}.${number}${ext}`;
    const trashed = {
      file: NodePath.join(trash.root, "files", free),
      note: NodePath.join(trash.root, "info", `${free}.trashinfo`),
    };
    if (await isThere(trashed.file)) continue;
    try {
      // The note goes first and takes the name, as the specification asks.
      await NodeFSP.writeFile(trashed.note, text, { flag: "wx", mode: 0o600 });
    } catch (cause) {
      if (errnoOf(cause) === "EEXIST") continue;
      throw cause;
    }
    try {
      await NodeFSP.rename(path, trashed.file);
      return trashed;
    } catch (cause) {
      await NodeFSP.rm(trashed.note, { force: true });
      if (errnoOf(cause) === "EXDEV") return null;
      throw cause;
    }
  }
}

/** Puts it back where it was and answers where that is, because its name can be taken by now. */
export async function takeFromTrash(trashed: Trashed, path: string): Promise<string> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  const free = await freeName(path);
  await NodeFSP.rename(trashed.file, free);
  await NodeFSP.rm(trashed.note, { force: true });
  return free;
}

export async function removeFromTrash(trashed: Trashed): Promise<void> {
  await NodeFSP.rm(trashed.file, { recursive: true, force: true });
  await NodeFSP.rm(trashed.note, { force: true });
}
