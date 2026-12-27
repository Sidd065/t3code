import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type NoteTask, noteTasks, withNewTask } from "@t3tools/client-runtime/fork/notes";
import { FORK_TEXT_MAX_LENGTH } from "@t3tools/contracts/fork/texts";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text, AppTextInput, PLAIN_INPUT_CLASS_NAME } from "../components/ui/AppText";
import * as Dialog from "../components/ui/Dialog";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListSection } from "../components/ui/ListSection";
import { Sheet } from "../components/ui/Sheet";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { cn } from "../lib/cn";
import { insertIntoMessage } from "./insertIntoMessage";
import type { NoteSheetRequest } from "./sheets";
import { forkTexts } from "./texts";

function TaskRow({
  task,
  onTick,
  onInsert,
}: {
  readonly task: NoteTask;
  readonly onTick: () => void;
  readonly onInsert: () => void;
}) {
  return (
    <View className="min-h-12 flex-row items-center bg-grouped-card">
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={task.text}
        accessibilityState={{ checked: task.isDone }}
        className="min-h-12 min-w-0 flex-1 flex-row items-center gap-3 py-2 pl-4 active:opacity-70"
        onPress={onTick}
      >
        <SymbolView
          name={task.isDone ? "checkmark.circle.fill" : "circle"}
          size={22}
          tintColorClassName={task.isDone ? "accent-primary-text" : "accent-icon-muted"}
          type="monochrome"
        />
        <Text
          textRole="body"
          className={cn(
            "min-w-0 flex-1",
            task.isDone ? "text-foreground-muted line-through" : "text-foreground",
          )}
        >
          {task.text === "" ? "(empty)" : task.text}
        </Text>
      </Pressable>
      {task.isDone || task.text === "" ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Insert ${task.text}`}
          className="min-h-12 justify-center px-4 active:opacity-70"
          onPress={onInsert}
        >
          <Text className="text-sm font-t3-medium text-primary">Insert</Text>
        </Pressable>
      )}
    </View>
  );
}

function NewTaskRow({ onAdd }: { readonly onAdd: (text: string) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    if (text.trim() === "") return;
    onAdd(text.trim());
    setText("");
  };
  return (
    <View className="min-h-12 flex-row items-center gap-3 bg-grouped-card pl-4">
      <SymbolView name="plus" size={22} tintColorClassName="accent-icon-muted" type="monochrome" />
      <AppTextInput
        accessibilityLabel="New to-do"
        placeholder="Add a to-do"
        value={text}
        onChangeText={setText}
        onSubmitEditing={add}
        returnKeyType="done"
        // Stays open, so that several can be written one after the other.
        submitBehavior="submit"
        className={cn(PLAIN_INPUT_CLASS_NAME, "min-h-12 flex-1")}
      />
      {text.trim() === "" ? null : (
        <Pressable
          accessibilityRole="button"
          className="min-h-12 justify-center px-4 active:opacity-70"
          onPress={add}
        >
          <Text className="text-sm font-t3-medium text-primary">Add</Text>
        </Pressable>
      )}
    </View>
  );
}

export function ThreadNoteSheet({
  request: { thread, draftKey },
  onClose,
}: {
  readonly request: NoteSheetRequest;
  readonly onClose: () => void;
}) {
  const [isOpen, setIsOpen] = useState(true);
  const note = useAtomValue(forkTexts.noteAtom(scopedThreadKey(thread)));
  const tasks = noteTasks(note);
  const isEmpty = note.trim() === "";
  const change = (text: string) => forkTexts.setNote(thread, text);
  const insert = (text: string) => {
    insertIntoMessage(draftKey, text);
    setIsOpen(false);
  };
  return (
    <Sheet title="Notes" open={isOpen} onClose={onClose} fullHeight>
      <SheetFormScrollView>
        <ListSection
          title="To-do"
          separated
          {...(tasks.length > 0
            ? {
                trailing: (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {tasks.filter(({ isDone }) => isDone).length} of {tasks.length} done
                  </Text>
                ),
              }
            : {})}
        >
          {tasks.map((task) => (
            <TaskRow
              key={task.offset}
              task={task}
              onTick={() => change(setMarkdownTaskChecked(note, task.offset, !task.isDone))}
              onInsert={() => insert(task.text)}
            />
          ))}
          <NewTaskRow onAdd={(text) => change(`${withNewTask(note)}${text}`)} />
        </ListSection>
        <ListSection
          title="Text"
          footer="The note is on all your devices. The agent sees only what you insert into a message."
        >
          <AppTextInput
            accessibilityLabel="Note"
            multiline
            // The field grows with its text and the sheet scrolls.
            scrollEnabled={false}
            maxLength={FORK_TEXT_MAX_LENGTH}
            placeholder="What you want to do next"
            value={note}
            onChangeText={change}
            textAlignVertical="top"
            className={cn(PLAIN_INPUT_CLASS_NAME, "min-h-32 px-4 py-3")}
          />
        </ListSection>
        {isEmpty ? null : (
          <ListSection separated>
            <ListActionRow
              icon="square.and.pencil"
              label={tasks.length > 0 ? "Insert the whole note" : "Insert into the message"}
              onPress={() => insert(note.trim())}
            />
            <ListActionRow
              icon="trash"
              label="Clear the note"
              tone="danger"
              onPress={() =>
                Dialog.confirm({
                  title: "Clear the note?",
                  message: "It is removed from all your devices.",
                  confirmText: "Clear",
                  destructive: true,
                  onConfirm: () => {
                    change("");
                    setIsOpen(false);
                  },
                })
              }
            />
          </ListSection>
        )}
      </SheetFormScrollView>
    </Sheet>
  );
}
