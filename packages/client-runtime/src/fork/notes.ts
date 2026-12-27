/** What stands in a thread's note. It is plain text, with Markdown task lists for tick boxes. */

const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](.*)$/;
const LINE_START = /^\s*(?:(?:#{1,6}|[>*+-])\s+)*/;

export interface NoteTask {
  /** Where its tick box is in the note. */
  readonly offset: number;
  readonly isDone: boolean;
  readonly text: string;
}

interface NoteLine {
  readonly text: string;
  readonly task: NoteTask | null;
}

function linesOf(note: string): ReadonlyArray<NoteLine> {
  let start = 0;
  return note.split("\n").map((line) => {
    const [, before, mark, text = ""] = TASK.exec(line) ?? [];
    const offset = start + (before?.length ?? 0);
    start += line.length + 1;
    if (mark === undefined) return { text: line.replace(LINE_START, "").trim(), task: null };
    return { text: text.trim(), task: { offset, isDone: mark !== " ", text: text.trim() } };
  });
}

export const noteTasks = (note: string): ReadonlyArray<NoteTask> =>
  linesOf(note).flatMap(({ task }) => task ?? []);

/** The first open task, or else how the note starts. Null when only done tasks are left. */
export function nextStep(note: string): NoteLine | null {
  const lines = linesOf(note).filter(({ text }) => text !== "");
  return (
    lines.find(({ task }) => task?.isDone === false) ??
    lines.find(({ task }) => task === null) ??
    null
  );
}

/** What goes into the message: the next task, or a whole note that has none. */
export const insertedFromNote = (note: string) => nextStep(note)?.task?.text ?? note.trim();

export function withNewTask(note: string): string {
  const lines = note.trimEnd();
  if (/(?:^|\n)\s*[-*+]\s+\[ \]$/.test(lines)) return `${lines} `;
  return `${lines}${lines === "" ? "" : "\n"}- [ ] `;
}
