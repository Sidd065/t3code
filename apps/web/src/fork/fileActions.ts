/** Changes files on the machines, and says in notices what became of it. */
import { createFileActions } from "@t3tools/client-runtime/fork/fileActions";
import { uploadProgressText, uploadTitle } from "@t3tools/client-runtime/fork/files";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { requestConfirmDialog } from "../confirmDialog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPreparedConnection } from "../state/session";
import { askForName, askTaken } from "./FileDialogs";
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
  tell: ({ title, detail, isError, undo }) => {
    const notice = toastManager.add(
      stackedThreadToast({
        type: isError ? "error" : "success",
        title,
        ...(detail === null ? {} : { description: detail }),
        ...(undo === undefined
          ? {}
          : {
              actionProps: {
                children: "Undo",
                onClick: () => {
                  toastManager.close(notice);
                  undo();
                },
              },
            }),
        data: { hideCopyButton: true },
      }),
    );
  },
});

/** A small file is there before anybody could read that it is on its way. */
const SHOWN_AFTER_MS = 400;

/** Each upload has a notice while it runs. Whoever closes the notice does not stop the upload. */
export function followUploads() {
  const notices = new Map<number, { toast: string | null; timer: number }>();
  const uploadsNow = () => appAtomRegistry.get(fileActions.uploadsAtom);
  const show = (id: number) => {
    const upload = uploadsNow().find((one) => one.id === id);
    const notice = notices.get(id);
    if (upload === undefined || notice === undefined) return;
    const options = stackedThreadToast({
      type: "loading",
      title: uploadTitle(upload.paths, upload),
      description: uploadProgressText(upload.progress),
      timeout: 0,
      actionProps: { children: "Cancel", onClick: () => fileActions.stopUpload(id) },
      actionVariant: "outline",
      data: { hideCopyButton: true },
    });
    if (notice.toast === null) notice.toast = toastManager.add(options);
    else toastManager.update(notice.toast, options);
  };
  const unsubscribe = appAtomRegistry.subscribe(fileActions.uploadsAtom, (uploads) => {
    for (const { id } of uploads) {
      const notice = notices.get(id);
      if (notice?.toast) show(id);
      if (notice) continue;
      notices.set(id, { toast: null, timer: window.setTimeout(show, SHOWN_AFTER_MS, id) });
    }
    for (const [id, { toast, timer }] of notices) {
      if (uploads.some((one) => one.id === id)) continue;
      window.clearTimeout(timer);
      if (toast !== null) toastManager.close(toast);
      notices.delete(id);
    }
  });
  // The desktop app keeps its window open without a word when a page asks for that.
  const warn = (event: BeforeUnloadEvent) => {
    if (window.desktopBridge === undefined && uploadsNow().length > 0) event.preventDefault();
  };
  window.addEventListener("beforeunload", warn);
  return () => {
    window.removeEventListener("beforeunload", warn);
    unsubscribe();
  };
}
