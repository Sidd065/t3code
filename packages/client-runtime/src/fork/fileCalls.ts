/** The calls that change files on a machine, and what each app adds to them. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkDeletedFilesInput,
  ForkDeletedFilesRestoreResult,
  ForkFilePlace,
  ForkFilesCreateInput,
  ForkFilesDeleteInput,
  ForkFilesDeleteResult,
  ForkFilesMoveInput,
  ForkUploadsCancelInput,
  ForkUploadsStartInput,
  ForkUploadsStartResult,
} from "@t3tools/contracts/fork/files";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  type AtomCommand,
  atomCommandFailureMessage,
  runAtomCommand,
  squashAtomCommandFailure,
} from "../state/runtime.ts";
import type { FileQuestion } from "./files.ts";
import type { UploadTarget } from "./upload.ts";

type Command<Input, Output> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: Input },
  Output,
  unknown
>;

/** See `ForkFiles` and `ForkUploads` on the server. */
export interface FileCommands {
  readonly createFile: Command<ForkFilesCreateInput, ForkFilePlace>;
  readonly moveFile: Command<ForkFilesMoveInput, ForkFilePlace>;
  readonly deleteFiles: Command<ForkFilesDeleteInput, ForkFilesDeleteResult>;
  readonly restoreFiles: Command<ForkDeletedFilesInput, ForkDeletedFilesRestoreResult>;
  readonly startUploads: Command<ForkUploadsStartInput, ForkUploadsStartResult>;
  readonly cancelUploads: Command<ForkUploadsCancelInput, void>;
}

/** The folders of a machine that a file panel shows. */
export interface FilesRoot {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** What the app calls the top folder, such as the title of the project. */
  readonly name: string;
}

export interface FileNotice {
  readonly title: string;
  readonly detail: string | null;
  readonly isError: boolean;
  /** Brings back what the notice speaks of. */
  readonly undo?: () => void;
}

/** Null: the person changed their mind, and nothing goes up. */
export type TakenAnswer = "replace" | "keepBoth" | "skip" | null;

/** An app asks until a name is taken or the person gives up. */
export interface NameRequest {
  readonly title: string;
  readonly hint: string;
  /** What the field starts with. */
  readonly name: string;
  /** So many letters of it are selected at first. */
  readonly selected: number;
  readonly action: string;
  /** Null: done. Otherwise what is wrong with the name. */
  readonly submit: (typed: string) => Promise<string | null>;
}

export interface FilesApp {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly commands: FileCommands;
  readonly target: (environmentId: EnvironmentId) => UploadTarget;
  readonly confirm: (question: FileQuestion) => Promise<boolean>;
  readonly askForName: (request: NameRequest) => void;
  /** `canSkip`: other files go up in any case. */
  readonly askTaken: (question: FileQuestion, canSkip: boolean) => Promise<TakenAnswer>;
  readonly tell: (notice: FileNotice) => void;
}

export type Answer<A> =
  | { readonly value: A }
  | { readonly refused: string; readonly cause: unknown };

export const callWith =
  (registry: AtomRegistry.AtomRegistry) =>
  async <Input, Output>(
    command: Command<Input, Output>,
    { environmentId }: Pick<FilesRoot, "environmentId">,
    input: Input,
  ): Promise<Answer<Output>> => {
    const target = { environmentId, input };
    const result = await runAtomCommand(registry, command, target, { reportFailure: false });
    return result._tag === "Success"
      ? { value: result.value }
      : { refused: atomCommandFailureMessage(result), cause: squashAtomCommandFailure(result) };
  };
