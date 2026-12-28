/** Files that somebody picks on the phone, ready to be sent. */
import type { FileToSend } from "@t3tools/client-runtime/fork/upload";
import { Directory, File, FileMode, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { subscribeAppActive } from "../lib/appState";
import { beginForegroundHandoff } from "../lib/foreground-handoff";
import { uuidv4 } from "../lib/uuid";
import { tellAboutFile, tellBusy } from "./fileActions";

export type PickedKind = "files" | "media";

interface Picked {
  readonly uri: string;
  readonly name: string;
  readonly size: number | undefined;
}

/** These hand out a file as it lies on the phone. Another app may have to load it from the internet. */
const LIES_ON_THE_PHONE =
  /^content:\/\/com\.android\.(externalstorage|providers\.(media|downloads))\.documents\//;
const isCopy = ({ uri }: Picked) => uri.startsWith("file:");

async function pickDocuments(): Promise<ReadonlyArray<Picked>> {
  const { getDocumentAsync } = await import("expo-document-picker");
  const { assets } = await getDocumentAsync({
    multiple: true,
    // On Android the app would stand still until the last copy is there.
    copyToCacheDirectory: Platform.OS === "ios",
  });
  return (assets ?? []).map(({ uri, name, size }) => ({ uri, name, size }));
}

/** The originals. The picker copies them for the app. */
async function pickMedia(): Promise<ReadonlyArray<Picked>> {
  const { launchImageLibraryAsync } = await import("expo-image-picker");
  const { assets } = await launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    base64: false,
    quality: 1,
    shouldDownloadFromNetwork: true,
  });
  return (assets ?? []).map(({ uri, fileName }) => {
    const { name, size } = new File(uri);
    return { uri, name: fileName ?? name, size };
  });
}

/** So that any part of it can be read at any time, also a second time. */
async function withinReach(picked: Picked, folder: Directory): Promise<Picked> {
  if (isCopy(picked) || (LIES_ON_THE_PHONE.test(picked.uri) && picked.size !== undefined)) {
    return picked;
  }
  folder.create({ intermediates: true, idempotent: true });
  const copy = new File(folder, uuidv4());
  await new File(picked.uri).copy(copy);
  return { ...picked, uri: copy.uri, size: copy.size };
}

const pathOf = ({ name }: Picked) => name.replaceAll("/", "_").trim() || "file";

const toSend = (picked: Picked): FileToSend => ({
  path: pathOf(picked),
  size: picked.size ?? 0,
  read: async (start, end) => {
    const handle = new File(picked.uri).open(FileMode.ReadOnly);
    try {
      handle.offset = start;
      const bytes = await handle.readBytes(end - start);
      // The upload would ask for the missing rest again and again.
      if (bytes.byteLength < end - start) throw new Error(`“${picked.name}” became shorter.`);
      return bytes;
    } finally {
      handle.close();
    }
  },
});

const remove = (entry: File | Directory) => {
  if (entry.exists) entry.delete();
};

let runs = 0;

/** Lets the person pick, and hands the files to `send`. When that is through, the copies go. */
export async function pickFiles(
  kind: PickedKind,
  send: (files: ReadonlyArray<FileToSend>) => Promise<void>,
) {
  const allCopies = new Directory(Paths.cache, "agent-companion-uploads");
  // Left behind when Android closed the app in the middle of an upload.
  if (runs === 0) remove(allCopies);
  runs += 1;
  const copies = new Directory(allCopies, uuidv4());
  let picked: ReadonlyArray<Picked> = [];
  let endBusy = () => {};
  const unsubscribe = subscribeAppActive(() => {
    unsubscribe();
    endBusy = tellBusy("Getting the files…");
  });
  const stopWaiting = () => {
    unsubscribe();
    endBusy();
  };
  const endHandoff = beginForegroundHandoff();
  try {
    picked = await (kind === "files" ? pickDocuments() : pickMedia()).finally(endHandoff);
    const files: Array<FileToSend> = [];
    for (const one of picked) {
      try {
        files.push(toSend(await withinReach(one, copies)));
      } catch (cause) {
        // The others go up, and the notice at the end names this one.
        files.push({ path: pathOf(one), size: 0, read: () => Promise.reject(cause) });
      }
    }
    stopWaiting();
    await send(files);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    tellAboutFile({ title: "Not uploaded", detail, isError: true });
  } finally {
    stopWaiting();
    runs -= 1;
    remove(copies);
    for (const { uri } of picked.filter(isCopy)) remove(new File(uri));
  }
}
