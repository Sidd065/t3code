import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { machineNames } from "@t3tools/client-runtime/fork/accountViews";
import type { TrashMachine } from "@t3tools/client-runtime/fork/machines";
import {
  DELETED_THREADS_LIST,
  deletedTerms,
  deletedThreads,
  deleteForGoodQuestion,
  NOT_DELETED,
  NOT_RESTORED,
  restoredTo,
} from "@t3tools/client-runtime/fork/trash";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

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
import { refreshArchivedThreadsForEnvironment } from "../lib/archivedThreadsState";
import { useProject, waitForThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { textDirection } from "../textDirection";
import { buildThreadRouteParams } from "../threadRoutes";
import { dropDraft } from "./deletedThreads";
import { DELETED_THREADS } from "./settingsSearch";
import { forkMachines, useActOnMachines } from "./state";
import { useNowMinuteMs } from "./useNowMinuteMs";

/** Asks first, because nothing brings these threads back. */
function useDeleteForGood() {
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
  const deleteForGood = useDeleteForGood();
  const [isBusy, setIsBusy] = useState(false);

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
  const whileBusy = async (work: () => Promise<void>) => {
    setIsBusy(true);
    await work();
    setIsBusy(false);
  };

  return (
    <SettingsRow
      title={<span dir={textDirection(title)}>{title}</span>}
      description={[
        ...(project === null ? [] : [project.title]),
        ...(showsMachine ? [machine.label] : []),
        deletedTerms(thread, now, (iso) => formatRelativeTimeLabel(iso, m, now)),
      ].join(" · ")}
      control={
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={isBusy}
            aria-label={`Restore ${title}`}
            onClick={() => void whileBusy(bringBack)}
          >
            Restore
          </Button>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={isBusy}
                aria-label={`Delete ${title} for good`}
                onClick={() =>
                  void whileBusy(() => deleteForGood([{ ...machine, deleted: [thread] }]))
                }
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

/** The threads of all machines that were deleted and can come back. */
export function DeletedThreadsPage() {
  const now = useNowMinuteMs();
  const machines = useAtomValue(forkMachines.trashMachinesAtom);
  const deleteForGood = useDeleteForGood();
  const list = deletedThreads(machines);
  const offline = machines.filter(({ online }) => !online);
  const isLoading = machines.some(({ online, deleted }) => online && deleted === null);
  const isUnknown = offline.length > 0 && offline.length === machines.length;
  const { title, detail, empty } = DELETED_THREADS_LIST;
  return (
    <SettingsPageContainer>
      {list.length > 0 ? (
        <SettingsSection
          id={DELETED_THREADS.id}
          title={title}
          description={detail}
          headerAction={
            list.length > 1 ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() =>
                  void deleteForGood(machines.filter(({ deleted }) => deleted?.length))
                }
              >
                Delete all
              </Button>
            ) : null
          }
        >
          {list.map(({ machine, thread }) => (
            <DeletedThread
              key={`${machine.environmentId}:${thread.threadId}`}
              machine={machine}
              thread={thread}
              showsMachine={machines.length > 1}
              now={now}
            />
          ))}
        </SettingsSection>
      ) : isLoading ? (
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
