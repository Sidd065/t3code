import { linkOrigins } from "@t3tools/client-runtime/fork/machineUrls";
import type { SavedTexts } from "@t3tools/client-runtime/fork/textSync";
import { setLinkOrigins } from "@t3tools/shared/fork/ownLinks";
import { File, Paths } from "expo-file-system";

import { environmentCatalog } from "../connection/catalog";
import { isAppActive, subscribeAppState } from "../lib/appState";
import { writeFileAtomically } from "../lib/atomic-file";
import { SerializedAsyncQueue } from "../lib/serialized-async-queue";
import { appAtomRegistry } from "../state/atom-registry";
import { waitForComposerDraftsLoaded } from "../state/use-composer-drafts";
import { userInputDraftsByRequestKeyAtom } from "../state/use-selected-thread-requests";
import { forkMachines } from "./machines";
import { startNotifications } from "./notifications";
import { forkTexts } from "./texts";

const textsFile = () => new File(Paths.document, "agent-companion-texts.json");

function readTexts(): Partial<SavedTexts> | null {
  try {
    return JSON.parse(textsFile().textSync()) as Partial<SavedTexts>;
  } catch {
    // The first start, or a file that broke. The servers have the texts too.
    return null;
  }
}

function startForkTexts() {
  const writes = new SerializedAsyncQueue();
  return forkTexts.start({
    saved: readTexts(),
    save: (texts) => {
      const content = JSON.stringify(texts);
      void writes
        .run(() => writeFileAtomically(textsFile(), content))
        .catch((cause: unknown) => console.warn("[fork] texts were not saved", cause));
    },
  });
}

/** A question gets its whole time again while the owner writes an answer. */
function watchAnswers() {
  const answering = forkMachines.answeringSignal(appAtomRegistry);
  let before = appAtomRegistry.get(userInputDraftsByRequestKeyAtom);
  return appAtomRegistry.subscribe(userInputDraftsByRequestKeyAtom, (drafts) => {
    answering(before, drafts, Date.now());
    before = drafts;
  });
}

/** What the fork does for as long as the app runs. */
export function installFork() {
  setLinkOrigins(linkOrigins(() => appAtomRegistry.get(environmentCatalog.catalogValueAtom)));
  const stops = [forkMachines.keepInStep(appAtomRegistry), watchAnswers(), startNotifications()];
  let isOver = false;
  // Before that, every unsent message on this phone would look like a deleted one.
  void waitForComposerDraftsLoaded().then(
    () => {
      if (isOver) return;
      const stopTexts = startForkTexts();
      // Android stops the timers of an app that is not on the screen.
      const stopFlush = subscribeAppState(() => {
        if (!isAppActive()) forkTexts.flush();
      });
      stops.push(stopFlush, stopTexts);
    },
    () => undefined,
  );
  return () => {
    isOver = true;
    stops.forEach((stop) => stop());
  };
}
