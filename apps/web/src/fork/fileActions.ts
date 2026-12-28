/** Changes files on the machines, and says in notices what became of it. */
import { createFileActions } from "@t3tools/client-runtime/fork/fileActions";
import { uploadProgressText, uploadTitle } from "@t3tools/client-runtime/fork/files";
import type { RunningUpload } from "@t3tools/client-runtime/fork/uploads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { stackedThreadToast } from "../components/ui/toast";
import { requestConfirmDialog } from "../confirmDialog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPreparedConnection } from "../state/session";
import { askForName, askTaken } from "./FileDialogs";
import { noticeWhileBusy, tellAboutFile, tellBusy } from "./fileNotices";
import { forkMachines } from "./state";

export const fileActions = createFileActions({
  registry: appAtomRegistry,
  commands: forkMachines.fileCommands,
  target: (environmentId: EnvironmentId) => ({
    address: () => readPreparedConnection(environmentId)?.httpBaseUrl ?? null,
    fetch: (url, init) => fetch(url, init),
  }),
  confirm: async ({ title, message }) =>
    (await requestConfirmDialog(`${title}\n${message}`, { variant: "destructive" })) === true,
  askForName,
  askTaken,
  tell: tellAboutFile,
  tellBusy,
});

const uploadNotice = (upload: RunningUpload) =>
  stackedThreadToast({
    type: "loading",
    title: uploadTitle(upload.paths, upload),
    description: uploadProgressText(upload.progress),
    timeout: 0,
    actionProps: { children: "Cancel", onClick: () => fileActions.stopUpload(upload.id) },
    actionVariant: "outline",
    data: { hideCopyButton: true },
  });

/** Each upload has a notice while it runs. Whoever closes the notice does not stop the upload. */
export function followUploads() {
  const notices = new Map<number, ReturnType<typeof noticeWhileBusy>>();
  const unsubscribe = appAtomRegistry.subscribe(fileActions.uploadsAtom, (uploads) => {
    for (const upload of uploads) {
      const notice = notices.get(upload.id);
      if (notice) notice.update(uploadNotice(upload));
      else notices.set(upload.id, noticeWhileBusy(uploadNotice(upload)));
    }
    for (const [id, notice] of notices) {
      if (uploads.some((one) => one.id === id)) continue;
      notice.end();
      notices.delete(id);
    }
  });
  // The desktop app keeps its window open without a word when a page asks for that.
  const warn = (event: BeforeUnloadEvent) => {
    const isUploading = appAtomRegistry.get(fileActions.uploadsAtom).length > 0;
    if (window.desktopBridge === undefined && isUploading) event.preventDefault();
  };
  window.addEventListener("beforeunload", warn);
  return () => {
    window.removeEventListener("beforeunload", warn);
    unsubscribe();
  };
}
