import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { useAtomCommand } from "../state/use-atom-command";
import { MoveThreadsDialogHost } from "./MoveThreadsDialog";
import { forkMachines } from "./state";
import { forkTexts } from "./texts";

/** The servers do not know each other, so whichever client sees two of them passes the news on. */
function useMachinesInStep() {
  const copies = useAtomValue(forkMachines.settingsToCopyAtom);
  const update = useAtomCommand(forkMachines.updateSettings, { reportFailure: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brings the servers in step, nothing on the page depends on it
  useEffect(() => {
    for (const copy of copies) void update(copy);
  }, [copies, update]);

  const news = useAtomValue(forkMachines.accountNewsAtom);
  const learn = useAtomCommand(forkMachines.learnAccounts, { reportFailure: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brings the servers in step, nothing on the page depends on it
  useEffect(() => {
    for (const item of news) void learn(item);
  }, [news, learn]);
}

/** Unsent messages and notes are the same on all devices. */
function useTextsInStep() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects a store with the servers for as long as the app is open
  useEffect(() => {
    const stop = forkTexts.start();
    const { flush } = forkTexts;
    // Hidden is the last that a page hears for certain before it is gone.
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      stop();
    };
  }, []);
}

/** What the fork keeps open next to every page. */
export function ForkHost() {
  useMachinesInStep();
  useTextsInStep();
  return <MoveThreadsDialogHost />;
}
