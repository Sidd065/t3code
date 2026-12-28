import type { FileNotice } from "@t3tools/client-runtime/fork/fileCalls";

import { stackedThreadToast, toastManager } from "../components/ui/toast";

type NoticeOptions = ReturnType<typeof stackedThreadToast>;

export const tellAboutFile = ({ title, detail, isError, undo }: FileNotice) => {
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
};

/** Most work is done before anybody could read that it goes on. */
const SHOWN_AFTER_MS = 400;

/** A notice for the time that something takes. */
export function noticeWhileBusy(first: NoticeOptions) {
  let options = first;
  let notice: string | null = null;
  const timer = window.setTimeout(() => {
    notice = toastManager.add(options);
  }, SHOWN_AFTER_MS);
  return {
    update: (next: NoticeOptions) => {
      options = next;
      if (notice !== null) toastManager.update(notice, next);
    },
    end: () => {
      window.clearTimeout(timer);
      if (notice !== null) toastManager.close(notice);
    },
  };
}

export const tellBusy = (title: string) =>
  noticeWhileBusy(
    stackedThreadToast({ type: "loading", title, timeout: 0, data: { hideCopyButton: true } }),
  ).end;
