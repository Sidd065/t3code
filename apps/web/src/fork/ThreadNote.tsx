import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  insertedFromNote,
  nextStep,
  type NoteTask,
  noteTasks,
  withNewTask,
} from "@t3tools/client-runtime/fork/notes";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { FORK_TEXT_MAX_LENGTH } from "@t3tools/contracts/fork/texts";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { ListTodoIcon, StickyNoteIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ComposerBanner } from "../components/chat/ComposerBanner";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Textarea } from "../components/ui/textarea";
import { toastManager } from "../components/ui/toast";
import { stackedThreadToast } from "../components/ui/toastHelpers";
import { readComposerDraftPrompt } from "../composerDraftStore";
import { cn } from "../lib/utils";
import { closeNote, openNote, useOpenNotes } from "./openNotes";
import { forkTexts } from "./texts";

function moveToEnd(field: HTMLTextAreaElement | null) {
  if (field === null) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  field.scrollTop = field.scrollHeight;
}

function clearNote(thread: ScopedThreadRef, note: string) {
  forkTexts.setNote(thread, "");
  closeNote(thread);
  if (note.trim() === "") return;
  const toast = toastManager.add(
    stackedThreadToast({
      type: "info",
      title: "Note cleared",
      actionProps: {
        children: "Undo",
        onClick: () => {
          toastManager.close(toast);
          forkTexts.setNote(thread, note);
        },
      },
    }),
  );
}

function TaskList({
  tasks,
  onTick,
}: {
  readonly tasks: ReadonlyArray<NoteTask>;
  readonly onTick: (task: NoteTask) => void;
}) {
  return (
    <ComposerBanner.Scroll className="max-h-32">
      <ul className="flex flex-col gap-1 px-1.5 py-0.5">
        {tasks.map((task) => (
          <li key={task.offset}>
            <label className="flex cursor-pointer items-start gap-2">
              <Checkbox
                className="mt-px"
                checked={task.isDone}
                onCheckedChange={() => onTick(task)}
              />
              <span
                dir="auto"
                className={cn(
                  "min-w-0 wrap-anywhere",
                  task.isDone && "text-muted-foreground line-through",
                )}
              >
                {task.text === "" ? "(empty)" : task.text}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </ComposerBanner.Scroll>
  );
}

/** The owner's note about a thread, above the message field. The agent sees only what is inserted. */
export function ThreadNote({
  thread,
  onInsert,
}: {
  readonly thread: ScopedThreadRef;
  /** False while the message field takes no text. */
  readonly onInsert: (text: string) => boolean;
}) {
  const key = scopedThreadKey(thread);
  const note = useAtomValue(forkTexts.noteAtom(key));
  const isOpen = useOpenNotes(({ open }) => open.has(key));
  const wantsFocus = useOpenNotes(({ focus }) => focus === key);
  const [selected, setSelected] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the cursor into the field that opening the note just added to the page
  useEffect(() => {
    const view = field.current?.ownerDocument.defaultView;
    if (!isOpen || !wantsFocus || !view) return;
    moveToEnd(field.current);
    // A thread that opens gives the cursor to its message field, one frame later.
    let frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(() => {
        if (view.document.activeElement !== field.current) moveToEnd(field.current);
        useOpenNotes.setState({ focus: null });
      });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [isOpen, wantsFocus]);

  if (!isOpen && note.trim() === "") return null;
  const tasks = noteTasks(note);
  const next = nextStep(note);
  const change = (text: string) => forkTexts.setNote(thread, text);
  const tick = ({ offset, isDone }: NoteTask) =>
    change(setMarkdownTaskChecked(note, offset, !isDone));
  const insert = () => {
    const text = isOpen && selected.trim() !== "" ? selected.trim() : insertedFromNote(note);
    const isFirst = (readComposerDraftPrompt(thread) ?? "").trim() === "";
    if (onInsert(isFirst ? text : `\n${text}`)) return;
    toastManager.add({ type: "error", title: "The message field takes no text right now" });
  };
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable" data-chat-composer-collapsed-controls="true">
        <ComposerBanner.Row layout={isOpen ? "wrap-actions" : "inline"} className="relative">
          <ComposerBanner.Icon>
            <StickyNoteIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="gap-1.5">
            {!isOpen && next?.task ? (
              <Checkbox
                className="relative z-10"
                aria-label="Done"
                checked={false}
                onCheckedChange={() => next.task && tick(next.task)}
              />
            ) : null}
            <button
              type="button"
              dir="auto"
              aria-expanded={isOpen}
              className={cn(
                "min-w-0 flex-1 cursor-pointer truncate text-start outline-none before:absolute before:inset-0 before:rounded-sm focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring",
                isOpen ? "text-muted-foreground" : "text-foreground/80",
              )}
              onClick={() => (isOpen ? closeNote(thread) : openNote(thread))}
            >
              {isOpen ? "Notes" : (next?.text ?? "All done")}
            </button>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {tasks.length > 0 ? (
              <ComposerBanner.Count>
                {tasks.filter(({ isDone }) => isDone).length}/{tasks.length}
              </ComposerBanner.Count>
            ) : null}
            {isOpen ? (
              <Button
                className="relative z-10"
                size="xs"
                variant="ghost"
                onClick={() => {
                  flushSync(() => change(withNewTask(note)));
                  moveToEnd(field.current);
                }}
              >
                <ListTodoIcon />
                To-do
              </Button>
            ) : null}
            {note.trim() === "" ? null : (
              <Button className="relative z-10" size="xs" variant="ghost" onClick={insert}>
                {isOpen && selected.trim() !== ""
                  ? "Insert selection"
                  : next?.task
                    ? "Insert next"
                    : "Insert"}
              </Button>
            )}
            {isOpen && note !== "" ? (
              <Button
                className="relative z-10"
                size="icon-xs"
                variant="ghost"
                aria-label="Clear the note"
                onClick={() => clearNote(thread, note)}
              >
                <Trash2Icon />
              </Button>
            ) : null}
            <ComposerBanner.ToggleIcon expanded={isOpen} />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        {isOpen ? (
          <ComposerBanner.Children>
            <div className="flex flex-col gap-1.5 px-1 pt-0.5 pb-1">
              {tasks.length > 0 ? <TaskList tasks={tasks} onTick={tick} /> : null}
              <Textarea
                ref={field}
                size="sm"
                rows={3}
                aria-label="Notes"
                placeholder="What you want to do next. It is on all your devices, and the agent sees only what you insert."
                maxLength={FORK_TEXT_MAX_LENGTH}
                value={note}
                onChange={(event) => change(event.currentTarget.value)}
                onSelect={({ currentTarget: { value, selectionStart, selectionEnd } }) =>
                  setSelected(value.slice(selectionStart, selectionEnd))
                }
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  // Elsewhere in a chat this key stops the agent.
                  event.preventDefault();
                  event.stopPropagation();
                  closeNote(thread);
                }}
              />
            </div>
          </ComposerBanner.Children>
        ) : null}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
