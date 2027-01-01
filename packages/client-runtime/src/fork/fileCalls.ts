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

import { isLostTransportCause } from "../rpc/client.ts";
import { type AtomCommand, runAtomCommand, squashAtomCommandFailure } from "../state/runtime.ts";
import { shouldRetryThreadOutboxDelivery } from "../state/threadOutbox.ts";
import { failureText } from "./failureText.ts";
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
  readonly copyFile: Command<ForkFilesMoveInput, ForkFilePlace>;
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

/** What is new or other than before. */
export interface FileNews {
  readonly cwd: string;
  readonly paths: ReadonlyArray<string>;
  /** A panel with the same `cwd` opens it. */
  readonly folder: string;
  /** For an entry that had another path before. */
  readonly moved?: { readonly from: string; readonly to: string };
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
  /** What the app does after that. */
  readonly doing: string;
  /** Null: done. Otherwise what stands in the way, also for a person who has closed the question. */
  readonly submit: (typed: string) => Promise<FileNotice | null>;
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
  /** Says what takes a while, until the returned function is called. */
  readonly tellBusy: (title: string) => () => void;
}

export interface Refusal {
  readonly refused: string;
  /** The connection broke after the call went out, so the machine may have done it. */
  readonly isUnknown: boolean;
  /** Only the connection is at fault. */
  readonly isBroken: boolean;
  readonly cause: unknown;
}

export const callWith =
  (registry: AtomRegistry.AtomRegistry) =>
  async <Input, Output>(
    command: Command<Input, Output>,
    { environmentId }: Pick<FilesRoot, "environmentId">,
    input: Input,
  ): Promise<{ readonly value: Output } | Refusal> => {
    const target = { environmentId, input };
    const result = await runAtomCommand(registry, command, target, { reportFailure: false });
    if (result._tag === "Success") return { value: result.value };
    const cause = squashAtomCommandFailure(result);
    const isUnknown = isLostTransportCause(result.cause);
    return {
      refused: failureText(result),
      isUnknown,
      isBroken: isUnknown || shouldRetryThreadOutboxDelivery(cause),
      cause,
    };
  };
