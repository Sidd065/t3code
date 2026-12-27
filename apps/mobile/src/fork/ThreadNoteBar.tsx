import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { insertedFromNote, nextStep } from "@t3tools/client-runtime/fork/notes";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { insertIntoMessage } from "./insertIntoMessage";
import { openNote } from "./sheets";
import { forkTexts } from "./texts";

/** The next step of the owner's note, above the message field. The agent sees only what is inserted. */
export function ThreadNoteBar({
  thread,
  draftKey,
}: {
  readonly thread: ScopedThreadRef;
  readonly draftKey: string;
}) {
  const note = useAtomValue(forkTexts.noteAtom(scopedThreadKey(thread)));
  if (note.trim() === "") return null;
  const next = nextStep(note);
  const task = next?.task ?? null;
  return (
    <View className="mx-3 mb-2 min-h-11 flex-row items-center rounded-xl border border-border bg-screen">
      {task === null ? (
        <View className="w-10 items-center">
          <SymbolView
            name="text.alignleft"
            size={16}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
      ) : (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel="Done"
          accessibilityState={{ checked: false }}
          className="h-11 w-10 items-center justify-center active:opacity-70"
          onPress={() => forkTexts.setNote(thread, setMarkdownTaskChecked(note, task.offset, true))}
        >
          <SymbolView
            name="circle"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Opens the note"
        className="min-h-11 min-w-0 flex-1 justify-center active:opacity-70"
        onPress={() => openNote(thread, draftKey)}
      >
        <Text className="text-sm text-foreground" numberOfLines={1}>
          {next?.text ?? "All done"}
        </Text>
      </Pressable>
      {next === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={task === null ? "Insert the note" : "Insert the next step"}
          className="min-h-11 justify-center px-3 active:opacity-70"
          onPress={() => insertIntoMessage(draftKey, insertedFromNote(note))}
        >
          <Text className="text-sm font-t3-medium text-primary">Insert</Text>
        </Pressable>
      )}
    </View>
  );
}
