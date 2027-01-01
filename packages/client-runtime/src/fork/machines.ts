/** What the servers of the fork know, for web and phone, and the calls that change it. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  ForkAccountMarks,
  ForkThreadRule,
  ForkThreadRules,
} from "@t3tools/contracts/fork/accounts";
import type { ForkDeletedFile } from "@t3tools/contracts/fork/files";
import { FORK_WS_METHODS } from "@t3tools/contracts/fork/rpc";
import type { ForkSettings } from "@t3tools/contracts/fork/settings";
import type { ForkShare, ForkShares } from "@t3tools/contracts/fork/shares";
import type { ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import type { ForkWait } from "@t3tools/contracts/fork/waits";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { type MatrixEnvironment, matrixEnvironmentIds } from "../environmentMatrix.ts";
import { createProvidersEnvironmentsAtom, type ProvidersEnvironment } from "../providersMatrix.ts";
import { parseThreadKey, threadKey } from "../state/entities.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "../state/runtime.ts";
import { sameData } from "../state/sameData.ts";
import { accountNews } from "./accountNews.ts";
import { answeringSignal } from "./answering.ts";
import { COMMAND_STOPS_LEVEL } from "./commandStops.ts";
import type { FileCommands } from "./fileCalls.ts";
import { FILES_LEVEL } from "./files.ts";
import { settingsToCopy } from "./settings.ts";
import { linksOfThread, SHARES_LEVEL } from "./shares.ts";
import { TRASH_LEVEL } from "./trash.ts";

export interface ForkMachine extends ProvidersEnvironment {
  /** Null while the machine is offline or not read yet, and on a server without the fork. */
  readonly settings: ForkSettings | null;
  readonly marks: ForkAccountMarks;
}

export interface SharingMachine extends Pick<ForkMachine, "environmentId" | "label"> {
  /** Null while the machine is not connected, because its links are not known then. */
  readonly shares: ForkShares | null;
}

export interface TrashMachine extends MatrixEnvironment {
  /** Null while the machine is not connected or not read yet. */
  readonly deleted: ReadonlyArray<ForkDeletedThread> | null;
  /** The same for files. An older server has none. */
  readonly files: ReadonlyArray<ForkDeletedFile> | null;
}

const NOT_DELETED_ATOM = Atom.make(() => false);
const NO_MARKS: ForkAccountMarks = {};
const NO_RULES: ForkThreadRules = {};
const NO_WAITS: ReadonlyArray<ForkWait> = [];
const NO_FILES: ReadonlyArray<ForkDeletedFile> = [];
const NO_LINKS_ATOM = Atom.make((): ReadonlyArray<ForkShare> => []);
const NO_RULE_ATOM = Atom.make((): ForkThreadRule | undefined => undefined);

export function createForkMachineAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  sources: Parameters<typeof createProvidersEnvironmentsAtom>[0],
) {
  const levelAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const config = get(sources.presentationsAtom).get(environmentId)?.serverConfig;
      return config?.environment.capabilities.fork ?? 0;
    }).pipe(Atom.withLabel(`fork:level:${environmentId}`)),
  );
  const hasForkAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(levelAtom(environmentId)) >= 1).pipe(
      Atom.withLabel(`fork:runs:${environmentId}`),
    ),
  );
  /** An older server or one of T3 Code itself does not know the call, so it is never asked. */
  const valueAtomFamily = <A, B>(
    label: string,
    empty: B,
    subscription: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: {};
    }) => Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
    knowsAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> = hasForkAtom,
  ) =>
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get): A | B =>
        get(knowsAtom(environmentId))
          ? Option.getOrElse(
              AsyncResult.value(get(subscription({ environmentId, input: {} }))),
              () => empty,
            )
          : empty,
      ).pipe(Atom.withLabel(`fork:${label}:${environmentId}`)),
    );

  const settingsAtom = valueAtomFamily(
    "settings",
    null,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:settings",
      tag: FORK_WS_METHODS.settingsSubscribe,
    }),
  );
  const marksAtom = valueAtomFamily(
    "accounts",
    NO_MARKS,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:accounts",
      tag: FORK_WS_METHODS.accountsSubscribe,
    }),
  );
  const rulesAtom = valueAtomFamily(
    "threads",
    NO_RULES,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:threads",
      tag: FORK_WS_METHODS.threadsSubscribe,
    }),
  );
  const waitsAtom = valueAtomFamily(
    "waits",
    NO_WAITS,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:waits",
      tag: FORK_WS_METHODS.waitsSubscribe,
    }),
  );

  const threadWaitsAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get) =>
      get(waitsAtom(environmentId)).filter((wait) => wait.threadId === threadId),
    ).pipe(Atom.withEquality(sameData), Atom.withLabel(`fork:thread-waits:${key}`));
  });

  const threadRuleAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make(
      (get): ForkThreadRule | undefined => get(rulesAtom(environmentId))[threadId],
    ).pipe(Atom.withEquality(sameData), Atom.withLabel(`fork:thread-rule:${key}`));
  });

  const environmentsAtom = createProvidersEnvironmentsAtom(sources);
  /** Every machine that is switched on in the client, the offline ones included. */
  const machinesAtom = Atom.make((get): ReadonlyArray<ForkMachine> => {
    const ids = matrixEnvironmentIds(get(sources.presentationsAtom), null);
    return get(environmentsAtom(JSON.stringify(ids))).map((environment) => ({
      ...environment,
      settings: environment.online ? get(settingsAtom(environment.environmentId)) : null,
      marks: get(marksAtom(environment.environmentId)),
    }));
  }).pipe(Atom.withLabel("fork:machines"));

  /** Empty while all machines that share their settings are in step. */
  const settingsToCopyAtom = Atom.make((get) => settingsToCopy(get(machinesAtom))).pipe(
    Atom.withEquality(sameData),
    Atom.withLabel("fork:settings-to-copy"),
  );

  /** Empty while each machine knows what the others know about their common accounts. */
  const accountNewsAtom = Atom.make((get) => accountNews(get(machinesAtom))).pipe(
    Atom.withEquality(sameData),
    Atom.withLabel("fork:account-news"),
  );

  const scheduler = createAtomCommandScheduler();
  const inTurn = {
    scheduler,
    concurrency: {
      mode: "serial",
      key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
    },
  } as const;
  const learnAccounts = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:accounts:learn",
    tag: FORK_WS_METHODS.accountsLearn,
    ...inTurn,
  });
  const updateSettings = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:settings:update",
    tag: FORK_WS_METHODS.settingsUpdate,
    ...inTurn,
  });
  const act = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:waits:act",
    tag: FORK_WS_METHODS.waitsAct,
    ...inTurn,
  });

  const createShare = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:shares:create",
    tag: FORK_WS_METHODS.sharesCreate,
    ...inTurn,
  });
  const canShareAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(levelAtom(environmentId)) >= SHARES_LEVEL &&
        get(createShare.permissionAtom(environmentId)),
    ).pipe(Atom.withLabel(`fork:can-share:${environmentId}`)),
  );
  const sharesAtom = valueAtomFamily(
    "shares",
    null,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:shares",
      tag: FORK_WS_METHODS.sharesSubscribe,
    }),
    canShareAtom,
  );
  const threadLinksAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get) => linksOfThread(get(sharesAtom(environmentId)), threadId)).pipe(
      Atom.withEquality(sameData),
      Atom.withLabel(`fork:thread-links:${key}`),
    );
  });
  /** Every machine whose threads can be shared, or could be, for all that is known without it. */
  const sharingMachinesAtom = Atom.make((get): ReadonlyArray<SharingMachine> =>
    get(machinesAtom).flatMap(({ environmentId, label, online }) => {
      if (!online) return [{ environmentId, label, shares: null }];
      return get(canShareAtom(environmentId))
        ? [{ environmentId, label, shares: get(sharesAtom(environmentId)) }]
        : [];
    }),
  ).pipe(Atom.withEquality(sameData), Atom.withLabel("fork:sharing-machines"));

  const keepsDeletedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(levelAtom(environmentId)) >= TRASH_LEVEL).pipe(
      Atom.withLabel(`fork:keeps-deleted:${environmentId}`),
    ),
  );
  const deletedAtom = valueAtomFamily(
    "deleted",
    null,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:deleted",
      tag: FORK_WS_METHODS.trashSubscribe,
    }),
    keepsDeletedAtom,
  );

  const deletedThreadAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make(
      (get) =>
        get(deletedAtom(environmentId))?.some((entry) => entry.threadId === threadId) ?? false,
    ).pipe(Atom.withLabel(`fork:thread-deleted:${key}`));
  });

  /** Apart from the rest, because a folder can be large and its disk slow. */
  const filesInTurn = {
    scheduler: createAtomCommandScheduler(),
    concurrency: inTurn.concurrency,
  };
  const fileCommands: FileCommands = {
    createFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:files:create",
      tag: FORK_WS_METHODS.filesCreate,
      ...filesInTurn,
    }),
    moveFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:files:move",
      tag: FORK_WS_METHODS.filesMove,
      ...filesInTurn,
    }),
    copyFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:files:copy",
      tag: FORK_WS_METHODS.filesCopy,
      ...filesInTurn,
    }),
    deleteFiles: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:files:delete",
      tag: FORK_WS_METHODS.filesDelete,
      ...filesInTurn,
    }),
    restoreFiles: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:deleted-files:restore",
      tag: FORK_WS_METHODS.deletedFilesRestore,
      ...filesInTurn,
    }),
    startUploads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:uploads:start",
      tag: FORK_WS_METHODS.uploadsStart,
      ...filesInTurn,
    }),
    cancelUploads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:uploads:cancel",
      tag: FORK_WS_METHODS.uploadsCancel,
      ...filesInTurn,
    }),
  };
  const deleteFilesForGood = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:deleted-files:delete",
    tag: FORK_WS_METHODS.deletedFilesDelete,
    ...filesInTurn,
  });
  const canChangeFilesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(levelAtom(environmentId)) >= FILES_LEVEL &&
        get(deleteFilesForGood.permissionAtom(environmentId)),
    ).pipe(Atom.withLabel(`fork:can-change-files:${environmentId}`)),
  );
  const deletedFilesAtom = valueAtomFamily(
    "deleted-files",
    null,
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:fork:deleted-files",
      tag: FORK_WS_METHODS.deletedFilesSubscribe,
    }),
    canChangeFilesAtom,
  );

  /** Not in turn with the rest, because an agent can take seconds to end a command. */
  const stopCommand = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:commands:stop",
    tag: FORK_WS_METHODS.commandsStop,
  });
  const canStopCommandsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(levelAtom(environmentId)) >= COMMAND_STOPS_LEVEL &&
        get(stopCommand.permissionAtom(environmentId)),
    ).pipe(Atom.withLabel(`fork:can-stop-commands:${environmentId}`)),
  );

  /** Every machine that keeps deleted threads, or could, for all that is known without it. */
  const trashMachinesAtom = Atom.make((get): ReadonlyArray<TrashMachine> =>
    get(machinesAtom).flatMap(({ environmentId, label, machine, online }) => {
      const place = { environmentId, label, machine, online };
      if (!online) return [{ ...place, deleted: null, files: null }];
      if (!get(keepsDeletedAtom(environmentId))) return [];
      const files = get(canChangeFilesAtom(environmentId))
        ? get(deletedFilesAtom(environmentId))
        : NO_FILES;
      return [{ ...place, deleted: get(deletedAtom(environmentId)), files }];
    }),
  ).pipe(Atom.withEquality(sameData), Atom.withLabel("fork:trash-machines"));
  return {
    hasForkAtom,
    settingsAtom,
    marksAtom,
    waitsAtom,
    /** The waits of one thread. It changes only when they do. */
    threadWaitsAtom: (thread: ScopedThreadRef) => threadWaitsAtomFamily(threadKey(thread)),
    /** What is set for this thread alone. */
    threadRuleAtom: (thread: ScopedThreadRef | null) =>
      thread === null ? NO_RULE_ATOM : threadRuleAtomFamily(threadKey(thread)),
    machinesAtom,
    updateSettings,
    /** The machines do not know each other, so every client that sees two of them passes the news on. */
    keepInStep: (registry: AtomRegistry.AtomRegistry) => {
      const options = { reportFailure: false };
      const stops = [
        registry.subscribe(
          settingsToCopyAtom,
          (copies) => {
            for (const copy of copies) void runAtomCommand(registry, updateSettings, copy, options);
          },
          { immediate: true },
        ),
        registry.subscribe(
          accountNewsAtom,
          (news) => {
            for (const item of news) void runAtomCommand(registry, learnAccounts, item, options);
          },
          { immediate: true },
        ),
      ];
      return () => stops.forEach((stop) => stop());
    },
    answeringSignal: (registry: AtomRegistry.AtomRegistry) =>
      answeringSignal(
        (environmentId) => registry.get(waitsAtom(environmentId)),
        (environmentId, waitId) => {
          const input = { waitId, action: { type: "answering" } } as const;
          void runAtomCommand(registry, act, { environmentId, input }, { reportFailure: false });
        },
      ),
    updateThreads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:threads:update",
      tag: FORK_WS_METHODS.threadsUpdate,
      ...inTurn,
    }),
    moveThreads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:threads:move",
      tag: FORK_WS_METHODS.threadsMove,
      ...inTurn,
    }),
    act,
    canShareAtom,
    sharesAtom,
    /** The links that lead to one thread, the newest first. */
    threadLinksAtom: (thread: ScopedThreadRef | null) =>
      thread === null ? NO_LINKS_ATOM : threadLinksAtomFamily(threadKey(thread)),
    sharingMachinesAtom,
    createShare,
    revokeShares: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:shares:revoke",
      tag: FORK_WS_METHODS.sharesRevoke,
      ...inTurn,
    }),
    keepsDeletedAtom,
    deletedThreadAtom: (thread: ScopedThreadRef | null) =>
      thread === null ? NOT_DELETED_ATOM : deletedThreadAtomFamily(threadKey(thread)),
    trashMachinesAtom,
    canChangeFilesAtom,
    createTerminal: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:terminal:create",
      tag: FORK_WS_METHODS.terminalsCreate,
      ...inTurn,
    }),
    renameTerminal: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:terminal:rename",
      tag: FORK_WS_METHODS.terminalsRename,
      ...inTurn,
    }),
    levelAtom,
    fileCommands,
    deleteFilesForGood,
    canStopCommandsAtom,
    stopCommand,
    restoreDeleted: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:trash:restore",
      tag: FORK_WS_METHODS.trashRestore,
      ...inTurn,
    }),
    deleteForGood: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork:trash:delete",
      tag: FORK_WS_METHODS.trashDelete,
      ...inTurn,
    }),
  };
}
