import { useAtomValue } from "@effect/atom-react";
import { NavigationContainerRefContext } from "@react-navigation/native";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import { rootNavigationRef } from "../lib/rootNavigation";
import { appAtomRegistry } from "../state/atom-registry";
import { appUpdateAtom } from "./appUpdate";
import { AppUpdateSheet } from "./AppUpdateSheet";
import { FileNotices } from "./FileNotices";
import { MoveThreadsSheet } from "./MoveThreadsSheet";
import { ShareSheet } from "./ShareSheet";
import { moveSheetAtom, noteSheetAtom, shareSheetAtom } from "./sheets";
import { ThreadNoteSheet } from "./ThreadNoteSheet";

/** The fork's sheets and notices, above every screen. */
export function ForkHost() {
  const note = useAtomValue(noteSheetAtom);
  const move = useAtomValue(moveSheetAtom);
  const share = useAtomValue(shareSheetAtom);
  const update = useAtomValue(appUpdateAtom);
  return (
    // These sheets sit beside the navigator. Menus inside them use its focus to handle Back.
    <NavigationContainerRefContext value={rootNavigationRef}>
      {note === null ? null : (
        <ThreadNoteSheet
          key={scopedThreadKey(note.thread)}
          request={note}
          onClose={() => appAtomRegistry.set(noteSheetAtom, null)}
        />
      )}
      {move === null ? null : (
        <MoveThreadsSheet request={move} onClose={() => appAtomRegistry.set(moveSheetAtom, null)} />
      )}
      {share === null ? null : (
        <ShareSheet
          key={scopedThreadKey(share)}
          thread={share}
          onClose={() => appAtomRegistry.set(shareSheetAtom, null)}
        />
      )}
      {update === null ? null : <AppUpdateSheet update={update} />}
      <FileNotices />
    </NavigationContainerRefContext>
  );
}
