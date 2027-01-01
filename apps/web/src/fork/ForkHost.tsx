import TerminalManager from "./TerminalManager";
import { linkOrigins } from "@t3tools/client-runtime/fork/machineUrls";
import { setLinkOrigins } from "@t3tools/shared/fork/ownLinks";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { environmentCatalog } from "../connection/catalog";
import { usePendingUserInputAnswers } from "../questionAttachments";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../threadRoutes";
import { followUploads } from "./fileActions";
import { FileDialogs } from "./FileDialogs";
import { startHeldMessages } from "./heldMessages";
import { MoveThreadsDialogHost } from "./MoveThreadsDialog";
import { forkMachines } from "./state";
import { forkTexts, startForkTexts } from "./texts";

setLinkOrigins(linkOrigins(() => appAtomRegistry.get(environmentCatalog.catalogValueAtom)));

// The React Compiler does not compile a component with an import() in it.
const loadDelivery = () => import("./sendHeldMessage");

/** What the fork keeps open next to every page. */
export function ForkHost() {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the stores with the servers for as long as the app is open
  useEffect(() => {
    const answering = forkMachines.answeringSignal(appAtomRegistry);
    // Loaded now, because the machine that is away may be the one that serves this page.
    const delivery = loadDelivery();
    const stops = [
      forkMachines.keepInStep(appAtomRegistry),
      startForkTexts(),
      startHeldMessages({
        send: async (...args) => (await delivery).sendHeldMessage(...args),
        open: (place) =>
          void router.navigate(
            typeof place === "string"
              ? { to: "/draft/$draftId", params: buildDraftThreadRouteParams(place) }
              : { to: "/$environmentId/$threadId", params: buildThreadRouteParams(place) },
          ),
      }),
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
  }, [router]);

  return (
    <>
      <MoveThreadsDialogHost />
      <TerminalManager />
      <FileDialogs />
    </>
  );
}
