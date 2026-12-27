import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { useAtomCommand } from "../state/use-atom-command";
import { MoveThreadsDialogHost } from "./MoveThreadsDialog";
import { forkMachines } from "./state";

/** A machine that was away gets the settings that changed meanwhile. */
function useSettingsInStep() {
  const copies = useAtomValue(forkMachines.settingsToCopyAtom);
  const update = useAtomCommand(forkMachines.updateSettings, { reportFailure: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the servers do not know each other, so whichever client sees both passes the settings on
  useEffect(() => {
    for (const copy of copies) void update(copy);
  }, [copies, update]);
}

/** What the fork keeps open next to every page. */
export function ForkHost() {
  useSettingsInStep();
  return <MoveThreadsDialogHost />;
}
