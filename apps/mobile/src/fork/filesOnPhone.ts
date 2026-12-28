/** Brings a file of a machine onto the phone: into its Downloads folder, or straight to another app. */
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { fileBasename } from "@t3tools/shared/path";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { downloadAndShareAttachment } from "../lib/attachmentDownload";
import { refreshAssetUrl } from "../state/assets";
import { tellAboutFile, tellBusy } from "./fileActions";

interface ForkFiles {
  /** Hands the file to Android's own downloads. */
  readonly download: (address: string, name: string) => Promise<void>;
  readonly mimeTypeOf: (name: string) => string;
}

const native =
  Platform.OS === "android" ? requireOptionalNativeModule<ForkFiles>("ForkFiles") : null;

/** Before Android 10, an app needs a permission for the Downloads folder. */
export const canDownload = native !== null && Number(Platform.Version) >= 29;

export interface FileOnMachine {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  /** The folder in which the thread works. */
  readonly workspace: string;
  /** Absolute. */
  readonly path: string;
}

async function addressOf(
  { environmentId, threadId, workspace, path }: FileOnMachine,
  signal?: AbortSignal,
) {
  const file = { path, disposition: "attachment" } as const;
  const resource: AssetResource =
    threadId === null
      ? { _tag: "draft-workspace-file", cwd: workspace, ...file }
      : { _tag: "media-file", threadId, ...file };
  const address = await refreshAssetUrl(environmentId, resource, signal);
  if (address === null) throw new Error("The machine is not connected.");
  return address;
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export async function downloadFile(file: FileOnMachine) {
  const name = fileBasename(file.path);
  try {
    await native?.download(await addressOf(file), name);
    const detail = "It goes to the Downloads folder.";
    tellAboutFile({ title: `Downloading “${name}”`, detail, isError: false });
  } catch (cause) {
    tellAboutFile({
      title: `“${name}” was not downloaded`,
      detail: reasonOf(cause),
      isError: true,
    });
  }
}

export async function shareFile(file: FileOnMachine) {
  const name = fileBasename(file.path);
  const stop = new AbortController();
  const endBusy = tellBusy(`Getting “${name}”…`, () => stop.abort());
  try {
    await downloadAndShareAttachment({
      url: await addressOf(file, stop.signal),
      attachment: { name, mimeType: native?.mimeTypeOf(name) ?? "application/octet-stream" },
      signal: stop.signal,
    });
  } catch (cause) {
    if (stop.signal.aborted) return;
    tellAboutFile({ title: `“${name}” was not shared`, detail: reasonOf(cause), isError: true });
  } finally {
    endBusy();
  }
}
