/** Files that somebody picks or drops, ready to be sent, with the folders they lie in. */
import type { FileToSend } from "@t3tools/client-runtime/fork/upload";
import { FORK_UPLOAD_FILES_MAX } from "@t3tools/contracts/fork/files";

const toSend = (path: string, file: File): FileToSend => ({
  path,
  size: file.size,
  // As bytes, because a changed or lost file then fails here and not as a broken connection.
  read: (start, end) => file.slice(start, end).arrayBuffer(),
});

const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;
const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;

async function* filesIn(entry: FileSystemEntry): AsyncGenerator<FileToSend> {
  const path = entry.fullPath.replace(/^\//, "");
  if (isFile(entry)) {
    try {
      yield toSend(path, await new Promise<File>((resolve, reject) => entry.file(resolve, reject)));
    } catch (cause) {
      yield { path, size: 0, read: () => Promise.reject(cause) };
    }
  } else if (isFolder(entry)) {
    const reader = entry.createReader();
    while (true) {
      const some = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (some.length === 0) return;
      for (const child of some) yield* filesIn(child);
    }
  }
}

/** Stops soon after the largest number that goes up at once, however large the folder is. */
export async function droppedFiles({ items }: DataTransfer): Promise<ReadonlyArray<FileToSend>> {
  // The browser empties the list as soon as the drop is handled. A picture out of a web page is no
  // entry of a disk.
  const dropped = [...items].flatMap((item) => item.webkitGetAsEntry() ?? item.getAsFile() ?? []);
  const files: Array<FileToSend> = [];
  for (const one of dropped) {
    for await (const file of one instanceof File ? [toSend(one.name, one)] : filesIn(one)) {
      files.push(file);
      if (files.length > FORK_UPLOAD_FILES_MAX) return files;
    }
  }
  return files;
}

/** A field that nothing refers to can be gone before its window closes, and the files with it. */
const openFields = new Set<HTMLInputElement>();

/** Lets the person pick files, or a folder with all that is in it. */
export function pickFiles(kind: "files" | "folder", onPicked: (files: Array<FileToSend>) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.webkitdirectory = kind === "folder";
  input.addEventListener("cancel", () => openFields.delete(input));
  input.addEventListener("change", () => {
    openFields.delete(input);
    onPicked(
      [...(input.files ?? [])].map((file) => toSend(file.webkitRelativePath || file.name, file)),
    );
  });
  openFields.add(input);
  input.click();
}
