/** Changes files on the machines. `FileNotices` shows above every screen what became of it. */
import { createFileActions } from "@t3tools/client-runtime/fork/fileActions";
import type { FileNotice, NameRequest, TakenAnswer } from "@t3tools/client-runtime/fork/fileCalls";
import type { FileQuestion } from "@t3tools/client-runtime/fork/files";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { fetch } from "expo/fetch";

import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentSession } from "../state/session";
import { forkMachines } from "./machines";

const SHOWN_MS = 5_000;
const SHOWN_AT_ONCE = 3;

interface Numbered {
  readonly id: number;
}

/** Something that takes a while. */
interface BusyNotice extends Numbered {
  readonly title: string;
  readonly stop?: () => void;
}

let lastId = 0;

export const fileNoticesAtom = Atom.make<ReadonlyArray<FileNotice & Numbered>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:file-notices"),
);

export const busyNoticesAtom = Atom.make<ReadonlyArray<BusyNotice>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:busy-notices"),
);

export const dismissFileNotice = (id: number) =>
  appAtomRegistry.update(fileNoticesAtom, (all) => all.filter((notice) => notice.id !== id));

export function tellAboutFile(notice: FileNotice) {
  const id = ++lastId;
  appAtomRegistry.update(fileNoticesAtom, (all) => [
    ...all.slice(1 - SHOWN_AT_ONCE),
    { ...notice, id },
  ]);
  // What went wrong stays until somebody has read it.
  if (!notice.isError) setTimeout(dismissFileNotice, SHOWN_MS, id);
}

/** Says what the app is busy with until the returned function is called. */
export function tellBusy(title: string, stop?: () => void) {
  const id = ++lastId;
  const notice = { id, title, ...(stop === undefined ? {} : { stop }) };
  appAtomRegistry.update(busyNoticesAtom, (all) => [...all, notice]);
  return () =>
    appAtomRegistry.update(busyNoticesAtom, (all) => all.filter((other) => other !== notice));
}

/** T3 Code shows one dialog at a time, and a second one would close the first without an answer. */
let lastAnswer: Promise<unknown> = Promise.resolve();
function inTurn<Answer>(ask: (give: (answer: Answer) => void) => void): Promise<Answer> {
  const answer = lastAnswer.then(() => new Promise<Answer>(ask));
  lastAnswer = answer;
  return answer;
}

async function askForName({
  title,
  hint,
  name,
  selected,
  action,
  doing,
  submit,
}: NameRequest): Promise<void> {
  let message = hint;
  let initialValue = name;
  let selection = { start: 0, end: selected };
  while (true) {
    const request = { title, message, label: "Name", initialValue, selection, confirmText: action };
    const typed = await inTurn<string | null>((give) =>
      Dialog.prompt({ ...request, onConfirm: give, onCancel: () => give(null) }),
    );
    if (typed === null || (typed === name && name !== "")) return;
    const endBusy = tellBusy(doing);
    const notice = await submit(typed);
    endBusy();
    if (notice === null) return;
    message = notice.detail ?? notice.title;
    initialValue = typed;
    selection = { start: typed.length, end: typed.length };
  }
}

const askTaken = ({ title, message }: FileQuestion, canSkip: boolean) =>
  inTurn<TakenAnswer>((give) => {
    const button = (text: string, answer: TakenAnswer) => ({ text, onPress: () => give(answer) });
    Dialog.alert(
      title,
      message,
      [
        canSkip ? button("Skip", "skip") : button("Cancel", null),
        button("Keep both", "keepBoth"),
        button("Replace", "replace"),
      ],
      {
        cancelable: true,
        onDismiss: () => {
          tellAboutFile({ title: "Not uploaded", detail: null, isError: false });
          give(null);
        },
      },
    );
  });

export const fileActions = createFileActions({
  registry: appAtomRegistry,
  commands: forkMachines.fileCommands,
  target: (environmentId) => ({
    address: () => {
      const connection = environmentSession.preparedConnectionValueAtom(environmentId);
      return Option.getOrNull(appAtomRegistry.get(connection))?.httpBaseUrl ?? null;
    },
    fetch,
  }),
  confirm: (question) =>
    inTurn((give) =>
      Dialog.confirm({
        ...question,
        confirmText: "Delete",
        destructive: true,
        onConfirm: () => give(true),
        onCancel: () => give(false),
      }),
    ),
  askForName: (request) => void askForName(request),
  askTaken,
  tell: tellAboutFile,
  tellBusy,
});
