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
  /** What the note says. When somebody empties the trash, the next file can get the same name there. */
  readonly says: string;
  /** The top folder of its disk, or null for the trash in the home folder. */
  readonly disk: string | null;
}

export const errnoOf = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;
/** An error that reads like one of the system. */
export const failure = (code: string) => Object.assign(new Error(code), { code });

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

/** False where nobody can write, as at the top of many disks. */
const openTrash = async (root: string) => {
  try {
    for (const part of ["files", "info"]) {
      await NodeFSP.mkdir(NodePath.join(root, part), { recursive: true, mode: 0o700 });
    }
    return true;
  } catch {
    return false;
  }
};

const diskOf = async (folder: string) => (await NodeFSP.stat(folder)).dev;

/** A file only changes its folder on its way to the trash, so each disk has a trash of its own. */
async function trashFor(folder: string, dataHome: string) {
  const inHome = NodePath.join(dataHome, "Trash");
  const disk = await diskOf(folder);
  if ((await openTrash(inHome)) && (await diskOf(inHome)) === disk) {
    return { root: inHome, disk: null };
  }
  let top = folder;
  while (top !== NodePath.dirname(top) && (await diskOf(NodePath.dirname(top))) === disk) {
    top = NodePath.dirname(top);
  }
  const root = NodePath.join(top, `.Trash-${process.getuid?.() ?? 0}`);
  return (await openTrash(root)) ? { root, disk: top } : null;
}

export const hasTrash = async (path: string, dataHome: string) =>
  (await trashFor(NodePath.dirname(path), dataHome)) !== null;

/** The note needs room for its ending, and a name has at most 255 bytes. */
const NAME_MAX_BYTES = 200;
const shortened = (name: string) =>
  Buffer.byteLength(name) <= NAME_MAX_BYTES
    ? name
    : Buffer.from(name)
        .subarray(0, NAME_MAX_BYTES)
        .toString()
        .replace(/\uFFFD+$/, "");

const NO_WAY_THERE = new Set(["EXDEV", "ENOSPC", "EDQUOT"]);

/**
 * Moves a file, folder or link to the trash. Null: its disk has none that we can write to, or is
 * full. `deletedAt` is the time on this machine's clock, such as `2026-12-28T18:40:00`.
 */
export async function moveToTrash(
  path: string,
  dataHome: string,
  deletedAt: string,
): Promise<Trashed | null> {
  const trash = await trashFor(NodePath.dirname(path), dataHome);
  if (trash === null || `${path}/`.startsWith(`${trash.root}/`)) return null;
  const { disk, root } = trash;
  const origin = disk === null ? path : NodePath.relative(disk, path);
  const says = [
    "[Trash Info]",
    `Path=${origin.split("/").map(encodeURIComponent).join("/")}`,
    `DeletionDate=${deletedAt}`,
    "",
  ].join("\n");
  const { name, ext } = NodePath.parse(shortened(NodePath.basename(path)));
  for (let number = 1; ; number++) {
    const free = number === 1 ? `${name}${ext}` : `${name}.${number}${ext}`;
    const file = NodePath.join(root, "files", free);
    const note = NodePath.join(root, "info", `${free}.trashinfo`);
    if ((await isThere(file)) || (await isThere(note))) continue;
    try {
      // The note goes first and takes the name, as the specification asks.
      await NodeFSP.writeFile(note, says, { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(path, file);
      return { file, note, says, disk };
    } catch (cause) {
      // Another program was quicker with this name.
      if (errnoOf(cause) === "EEXIST") continue;
      await NodeFSP.rm(note, { force: true });
      if (NO_WAY_THERE.has(errnoOf(cause) ?? "")) return null;
      throw cause;
    }
  }
}

/** Where a disk is not connected, its folder is missing or belongs to the disk above it. */
const isConnected = async (disk: string) => {
  const above = NodePath.dirname(disk);
  return (
    disk === above || ((await isThere(disk)) && (await diskOf(disk)) !== (await diskOf(above)))
  );
};

/** Fails with ENOENT when it left the trash, and with ENODEV while its disk is not connected. */
export async function checkTrashed({ file, note, says, disk }: Trashed): Promise<void> {
  if (disk !== null && !(await isConnected(disk))) throw failure("ENODEV");
  if ((await NodeFSP.readFile(note, "utf8")) !== says || !(await isThere(file))) {
    throw failure("ENOENT");
  }
}

/** Puts it back where it was and answers where that is, because its name can be taken by now. */
export async function takeFromTrash(trashed: Trashed, path: string): Promise<string> {
  await checkTrashed(trashed);
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  const free = await freeName(path);
  await NodeFSP.rename(trashed.file, free);
  await NodeFSP.rm(trashed.note, { force: true });
  return free;
}

export async function removeFromTrash(trashed: Trashed): Promise<void> {
  await checkTrashed(trashed);
  await NodeFSP.rm(trashed.file, { recursive: true, force: true });
  await NodeFSP.rm(trashed.note, { force: true });
}
