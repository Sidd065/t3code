import { requireNativeModule } from "expo";
import type { SharingOptions } from "expo-sharing";

const native = requireNativeModule<{
  shareAttachment(uri: string, mime: string, title: string): Promise<void>;
}>("ForkFiles");

export function shareFileFromSource(uri: string, options: SharingOptions) {
  return native.shareAttachment(
    uri,
    options.mimeType ?? "application/octet-stream",
    options.dialogTitle ?? "",
  );
}
