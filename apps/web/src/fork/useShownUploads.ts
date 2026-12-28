import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useAttachmentUploadStore } from "../lib/attachmentUploadQueue";
import { useEnvironmentConnected } from "../state/environments";

/** Leaves out what failed because the machine is away. T3 Code uploads it once it is back. */
export function useShownUploads(environmentId: EnvironmentId) {
  const uploads = useAttachmentUploadStore((state) => state.uploadsByImageId);
  if (useEnvironmentConnected(environmentId)) return uploads;
  return Object.fromEntries(
    Object.entries(uploads).filter(([, { status }]) => status !== "failed"),
  );
}
