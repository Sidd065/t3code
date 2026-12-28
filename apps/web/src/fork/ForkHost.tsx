import { linkOrigins } from "@t3tools/client-runtime/fork/machineUrls";
import { setLinkOrigins } from "@t3tools/shared/fork/ownLinks";
import { useEffect } from "react";

import { environmentCatalog } from "../connection/catalog";
import { usePendingUserInputAnswers } from "../questionAttachments";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { followUploads } from "./fileActions";
import { FileDialogs } from "./FileDialogs";
import { MoveThreadsDialogHost } from "./MoveThreadsDialog";
import { forkMachines } from "./state";
import { forkTexts, startForkTexts } from "./texts";

setLinkOrigins(linkOrigins(() => appAtomRegistry.get(environmentCatalog.catalogValueAtom)));

/** What the fork keeps open next to every page. */
export function ForkHost() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the stores with the servers for as long as the app is open
  useEffect(() => {
    const answering = forkMachines.answeringSignal(appAtomRegistry);
    const stops = [
      forkMachines.keepInStep(appAtomRegistry),
      startForkTexts(),
      followUploads(),
      usePendingUserInputAnswers.subscribe((drafts, before) =>
        answering(before, drafts, Date.now()),
      ),
    ];
    const { flush } = forkTexts;
    // Hidden is the last that a page hears for certain before it is gone.
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      stops.forEach((stop) => stop());
    };
  }, []);

  return (
    <>
      <MoveThreadsDialogHost />
      <FileDialogs />
    </>
  );
}
