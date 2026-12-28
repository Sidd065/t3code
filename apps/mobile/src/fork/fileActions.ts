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

function askForName({ title, hint, name, selected, action, submit }: NameRequest) {
  const ask = (message: string, value: string, start: number, end: number) =>
    void Dialog.prompt({
      title,
      message,
      label: "Name",
      initialValue: value,
      selection: { start, end },
      confirmText: action,
      onConfirm: async (typed) => {
        if (typed === name && name !== "") return;
        const wrong = await submit(typed);
        if (wrong !== null) ask(wrong, typed, typed.length, typed.length);
      },
    });
  ask(hint, name, 0, selected);
}

const askTaken = ({ title, message }: FileQuestion, canSkip: boolean) =>
  new Promise<TakenAnswer>((give) => {
    const button = (text: string, answer: TakenAnswer) => ({ text, onPress: () => give(answer) });
    Dialog.alert(
      title,
      message,
      [
        canSkip ? button("Skip", "skip") : button("Cancel", null),
        button("Keep both", "keepBoth"),
        button("Replace", "replace"),
      ],
      { cancelable: true, onDismiss: () => give(null) },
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
    new Promise((answer) => {
      void Dialog.confirm({
        ...question,
        confirmText: "Delete",
        destructive: true,
        onConfirm: () => answer(true),
        onCancel: () => answer(false),
      });
    }),
  askForName,
  askTaken,
  tell: tellAboutFile,
});
