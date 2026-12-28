import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { machineNames } from "@t3tools/client-runtime/fork/accountViews";
import {
  deletedFiles,
  deletedFileTerms,
  folderOf,
  forGoodQuestion,
  restoredFileText,
} from "@t3tools/client-runtime/fork/files";
import type { TrashMachine } from "@t3tools/client-runtime/fork/machines";
import {
  RECENTLY_DELETED,
  deletedTerms,
  deletedThreads,
  deleteForGoodQuestion,
  NOT_DELETED,
  NOT_RESTORED,
  restoredTo,
} from "@t3tools/client-runtime/fork/trash";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { ForkDeletedFile } from "@t3tools/contracts/fork/files";
import type { ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import { fileBasename } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { PierreEntryIcon } from "../components/chat/PierreEntryIcon";
import { PageEmptyState } from "../components/PageEmptyState";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { toastManager } from "../components/ui/toast";
import { requestConfirmDialog } from "../confirmDialog";
import { useTheme } from "../hooks/useTheme";
import { refreshArchivedThreadsForEnvironment } from "../lib/archivedThreadsState";
import { useProject, waitForThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { textDirection } from "../textDirection";
import { buildThreadRouteParams } from "../threadRoutes";
import { dropDraft } from "./deletedThreads";
import { fileActions } from "./fileActions";
import { RECENTLY_DELETED_PAGE } from "./settingsSearch";
import { forkMachines, useActOnMachines } from "./state";
import { useNowMinuteMs } from "./useNowMinuteMs";

/** Somebody can delete hundreds of files at once. */
const FILES_SHOWN = 50;

/** Something that can come back, with the two buttons that decide about it. */
function DeletedRow({
  name,
  icon,
  terms,
  onRestore,
  onDelete,
}: {
  readonly name: string;
  readonly icon?: ReactNode;
  /** Where it was, and how long it can come back. */
  readonly terms: ReadonlyArray<string>;
  readonly onRestore: () => Promise<void>;
  readonly onDelete: () => Promise<void>;
}) {
  const [isBusy, setIsBusy] = useState(false);
  const whileBusy = async (work: () => Promise<void>) => {
    setIsBusy(true);
    await work();
    setIsBusy(false);
  };
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="min-w-0 wrap-anywhere" dir={textDirection(name)}>
            {name}
          </span>
        </span>
      }
      description={<span className="wrap-anywhere">{terms.join(" · ")}</span>}
      control={
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={isBusy}
            aria-label={`Restore ${name}`}
            onClick={() => void whileBusy(onRestore)}
          >
            Restore
          </Button>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={isBusy}
                aria-label={`Delete ${name} for good`}
                onClick={() => void whileBusy(onDelete)}
              />
            }
            label="Delete for good"
          >
            <Trash2Icon />
          </SharedTooltipTrigger>
        </div>
      }
    />
  );
}

/** Asks first, because nothing brings these threads back. */
function useDeleteThreadsForGood() {
  const actOn = useActOnMachines(NOT_DELETED);
  const deleteForGood = useAtomCommand(forkMachines.deleteForGood, { reportFailure: false });
  return async (machines: ReadonlyArray<TrashMachine>) => {
    const { title, message } = deleteForGoodQuestion(machines.flatMap((it) => it.deleted ?? []));
    const isSure = await requestConfirmDialog(`${title}\n${message}`, { variant: "destructive" });
    if (isSure !== true) return;
    await actOn(machines, async ({ environmentId, deleted }) => {
      const threadIds = (deleted ?? []).map(({ threadId }) => threadId);
      const result = await deleteForGood({ environmentId, input: { threadIds } });
      if (result._tag === "Success") {
        for (const threadId of threadIds) dropDraft({ environmentId, threadId });
      }
      return result;
    });
  };
}

function DeletedThread({
  machine,
  thread,
  showsMachine,
  now,
}: {
  readonly machine: TrashMachine;
  readonly thread: ForkDeletedThread;
  readonly showsMachine: boolean;
  readonly now: number;
}) {
  const { environmentId } = machine;
  const { projectId, threadId, title, wasArchived } = thread;
  const m = useMessages();
  const navigate = useNavigate();
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const actOn = useActOnMachines(NOT_RESTORED);
  const restore = useAtomCommand(forkMachines.restoreDeleted, { reportFailure: false });
  const deleteForGood = useDeleteThreadsForGood();

  const bringBack = async () => {
    const ref = scopeThreadRef(environmentId, threadId);
    const isBack = await actOn([machine], () =>
      restore({ environmentId, input: { threadIds: [threadId] } }),
    );
    if (!isBack) return;
    ThreadUndo.invalidate("delete", scopedThreadKey(ref));
    refreshArchivedThreadsForEnvironment(environmentId);
    // The page of a thread that the list does not have yet leads back to the start.
    const canOpen = !wasArchived && (await waitForThreadShell(ref));
    const message = toastManager.add({
      type: "success",
      title: restoredTo(thread),
      ...(canOpen
        ? {
            actionProps: {
              children: "Open",
              onClick: () => {
                toastManager.close(message);
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(ref),
                });
              },
            },
          }
        : {}),
    });
  };

  return (
    <DeletedRow
      name={title}
      terms={[
        ...(project === null ? [] : [project.title]),
        ...(showsMachine ? [machine.label] : []),
        deletedTerms(thread, now, (iso) => formatRelativeTimeLabel(iso, m, now)),
      ]}
      onRestore={bringBack}
      onDelete={() => deleteForGood([{ ...machine, deleted: [thread] }])}
    />
  );
}

function useDeleteFilesForGood() {
  const actOn = useActOnMachines(NOT_DELETED);
  const deleteForGood = useAtomCommand(forkMachines.deleteFilesForGood, { reportFailure: false });
  return async (machines: ReadonlyArray<TrashMachine>) => {
    const { title, message } = forGoodQuestion(
      machines.flatMap(({ files }) => files ?? []),
      true,
    );
    const isSure = await requestConfirmDialog(`${title}\n${message}`, { variant: "destructive" });
    if (isSure !== true) return;
    await actOn(machines, ({ environmentId, files }) =>
      deleteForGood({ environmentId, input: { ids: (files ?? []).map(({ id }) => id) } }),
    );
  };
}

function DeletedFile({
  machine,
  file,
  showsMachine,
  now,
}: {
  readonly machine: TrashMachine;
  readonly file: ForkDeletedFile;
  readonly showsMachine: boolean;
  readonly now: number;
}) {
  const { environmentId } = machine;
  const { id, path, kind } = file;
  const m = useMessages();
  const { resolvedTheme } = useTheme();
  const actOn = useActOnMachines(NOT_RESTORED);
  const { restoreFiles } = forkMachines.fileCommands;
  const restore = useAtomCommand(restoreFiles, { reportFailure: false });
  const deleteForGood = useDeleteFilesForGood();

  const bringBack = async () => {
    await actOn([machine], async () => {
      const result = await restore({ environmentId, input: { ids: [id] } });
      const [place] = result._tag === "Success" ? result.value.paths : [];
      if (place !== undefined) {
        fileActions.changed(environmentId);
        toastManager.add({ type: "success", title: restoredFileText(place) });
      }
      return result;
    });
  };

  return (
    <DeletedRow
      name={fileBasename(path)}
      icon={<PierreEntryIcon pathValue={path} kind={kind} theme={resolvedTheme} />}
      terms={[
        folderOf(path),
        ...(showsMachine ? [machine.label] : []),
        deletedFileTerms(file, now, (iso) => formatRelativeTimeLabel(iso, m, now)),
      ]}
      onRestore={bringBack}
      onDelete={() => deleteForGood([{ ...machine, files: [file] }])}
    />
  );
}

/** What was deleted on all machines and can come back. */
export function RecentlyDeletedPage() {
  const now = useNowMinuteMs();
  const machines = useAtomValue(forkMachines.trashMachinesAtom);
  const deleteThreads = useDeleteThreadsForGood();
  const deleteFiles = useDeleteFilesForGood();
  const [showsAllFiles, setShowsAllFiles] = useState(false);
  const threads = deletedThreads(machines);
  const files = deletedFiles(machines);
  const shownFiles = showsAllFiles ? files : files.slice(0, FILES_SHOWN);
  const showsMachine = machines.length > 1;
  const offline = machines.filter(({ online }) => !online);
  const isLoading = machines.some(
    ({ online, deleted, files: onDisk }) => online && (deleted === null || onDisk === null),
  );
  const isUnknown = offline.length > 0 && offline.length === machines.length;
  const { empty } = RECENTLY_DELETED;
  const deleteAll = (work: () => Promise<void>) => (
    <Button size="xs" variant="ghost-muted" onClick={() => void work()}>
      Delete all
    </Button>
  );
  return (
    <SettingsPageContainer>
      {threads.length > 0 ? (
        <SettingsSection
          id={RECENTLY_DELETED_PAGE.id}
          title={RECENTLY_DELETED.threads.title}
          description={RECENTLY_DELETED.threads.detail}
          headerAction={
            threads.length > 1
              ? deleteAll(() => deleteThreads(machines.filter(({ deleted }) => deleted?.length)))
              : null
          }
        >
          {threads.map(({ machine, thread }) => (
            <DeletedThread
              key={`${machine.environmentId}:${thread.threadId}`}
              machine={machine}
              thread={thread}
              showsMachine={showsMachine}
              now={now}
            />
          ))}
        </SettingsSection>
      ) : null}
      {files.length > 0 ? (
        <SettingsSection
          title={RECENTLY_DELETED.files.title}
          description={RECENTLY_DELETED.files.detail}
          headerAction={
            files.length > 1
              ? deleteAll(() => deleteFiles(machines.filter((machine) => machine.files?.length)))
              : null
          }
        >
          {shownFiles.map(({ machine, file }) => (
            <DeletedFile
              key={`${machine.environmentId}:${file.id}`}
              machine={machine}
              file={file}
              showsMachine={showsMachine}
              now={now}
            />
          ))}
          {shownFiles.length < files.length ? (
            <div className="flex justify-center py-2">
              <Button size="xs" variant="ghost-muted" onClick={() => setShowsAllFiles(true)}>
                Show all {files.length} files
              </Button>
            </div>
          ) : null}
        </SettingsSection>
      ) : null}
      {threads.length + files.length > 0 ? null : isLoading ? (
        <SettingsLoadingNotice />
      ) : isUnknown ? null : (
        <PageEmptyState
          icon={<Trash2Icon />}
          title={empty.title}
          description={empty.detail}
          className="pt-20"
        />
      )}
      {offline.length > 0 ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          Not connected: {machineNames(offline)}
        </p>
      ) : null}
    </SettingsPageContainer>
  );
}
