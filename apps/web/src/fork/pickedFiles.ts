/** Files that somebody picks or drops, ready to be sent, with the folders they lie in. */
import type { FileToSend } from "@t3tools/client-runtime/fork/upload";
import type { PickedFiles } from "@t3tools/client-runtime/fork/uploads";
import { FORK_UPLOAD_FILES_MAX } from "@t3tools/contracts/fork/files";

const GIT = ".git";

const toSend = (path: string, file: File): FileToSend => ({
  path,
  size: file.size,
  // As bytes, because a changed or lost file then fails here and not as a broken connection.
  read: (start, end) => file.slice(start, end).arrayBuffer(),
});

const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;
const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;

interface Collected extends PickedFiles {
  readonly files: Array<FileToSend>;
  readonly unreadable: Array<string>;
  hasGit: boolean;
}

/** Stops soon after the largest number that goes up at once, however large the folder is. */
async function collect(entry: FileSystemEntry, picked: Collected): Promise<void> {
  if (picked.files.length > FORK_UPLOAD_FILES_MAX) return;
  if (entry.name === GIT) {
    picked.hasGit = true;
    return;
  }
  const path = entry.fullPath.replace(/^\//, "");
  try {
    if (isFile(entry)) {
      const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
      picked.files.push(toSend(path, file));
    } else if (isFolder(entry)) {
      const reader = entry.createReader();
      while (true) {
        const some = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        );
        if (some.length === 0) return;
        for (const child of some) await collect(child, picked);
      }
    }
  } catch {
    picked.unreadable.push(path);
  }
}

export async function droppedFiles({ items }: DataTransfer): Promise<PickedFiles> {
  // The browser empties the list as soon as the drop is handled. A picture out of a web page is no
  // entry of a disk.
  const dropped = [...items].flatMap((item) => item.webkitGetAsEntry() ?? item.getAsFile() ?? []);
  const picked: Collected = { files: [], unreadable: [], hasGit: false };
  for (const one of dropped) {
    // A file dropped on a pop-out window is no `File` of this page.
    if ("fullPath" in one) await collect(one, picked);
    else picked.files.push(toSend(one.name, one));
  }
  return picked;
}

/** A field that nothing refers to can be gone before its window closes, and the files with it. */
const openFields = new Set<HTMLInputElement>();

/** Lets the person pick files, or a folder with all that is in it, in the window they work in. */
export function pickFiles(
  kind: "files" | "folder",
  view: Window,
  onPicked: (picked: PickedFiles) => void,
) {
  const input = view.document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.webkitdirectory = kind === "folder";
  input.addEventListener("cancel", () => openFields.delete(input));
  input.addEventListener("change", () => {
    openFields.delete(input);
    const all = [...(input.files ?? [])].map((file) =>
      toSend(file.webkitRelativePath || file.name, file),
    );
    const files = all.filter(({ path }) => !path.split("/").includes(GIT));
    onPicked({ files, unreadable: [], hasGit: files.length < all.length });
  });
  openFields.add(input);
  input.click();
}
