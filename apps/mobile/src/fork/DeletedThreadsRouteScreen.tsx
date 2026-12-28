import { useAtomValue } from "@effect/atom-react";
import { machineNames } from "@t3tools/client-runtime/fork/accountViews";
import type { TrashMachine } from "@t3tools/client-runtime/fork/machines";
import {
  DELETED_THREADS_LIST,
  deletedTerms,
  deletedThreads,
  deleteForGoodQuestion,
  NOT_DELETED,
  restoredTo,
} from "@t3tools/client-runtime/fork/trash";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import { textDirection } from "@t3tools/shared/textDirection";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import * as Dialog from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListSection } from "../components/ui/ListSection";
import { ScreenScrollView } from "../components/ui/ScreenScrollView";
import { Toast } from "../components/ui/Toast";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { useOpenThread } from "../features/threads/thread-inspector-navigation";
import { useDeadlinePassed, useNowMinuteMs } from "../lib/clock";
import { scopedThreadKey } from "../lib/scopedEntities";
import { useProject, useThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { clearComposerDraft } from "../state/use-composer-drafts";
import { useRestoreThreads } from "./deletedThreads";
import { Hint } from "./Hint";
import { forkMachines } from "./machines";
import { useActOnMachines } from "./state";

const RESTORED_SHOWS_MS = 5_000;

interface Restored {
  readonly ref: ScopedThreadRef;
  readonly thread: ForkDeletedThread;
  readonly until: number;
}

/** Asks first, because nothing brings these threads back. */
function useDeleteForGood() {
  const actOn = useActOnMachines(NOT_DELETED);
  const deleteForGood = useAtomCommand(forkMachines.deleteForGood, { reportFailure: false });
  return (machines: ReadonlyArray<TrashMachine>) =>
    Dialog.confirm({
      ...deleteForGoodQuestion(machines.flatMap(({ deleted }) => deleted ?? [])),
      confirmText: "Delete",
      destructive: true,
      onConfirm: () =>
        void actOn(machines, async ({ environmentId, deleted }) => {
          const threadIds = (deleted ?? []).map(({ threadId }) => threadId);
          const result = await deleteForGood({ environmentId, input: { threadIds } });
          if (result._tag === "Success") {
            for (const id of threadIds) clearComposerDraft(scopedThreadKey(environmentId, id));
          }
          return result;
        }),
    });
}

function DeletedThread({
  machine,
  thread,
  showsMachine,
  onRestored,
}: {
  readonly machine: TrashMachine;
  readonly thread: ForkDeletedThread;
  readonly showsMachine: boolean;
  readonly onRestored: (restored: Restored) => void;
}) {
  const { environmentId } = machine;
  const { projectId, threadId, title } = thread;
  const m = useMessages();
  const now = useNowMinuteMs();
  const project = useProject({ environmentId, projectId });
  const restore = useRestoreThreads();
  const deleteForGood = useDeleteForGood();
  const [isBusy, setIsBusy] = useState(false);
  const place = [
    ...(project === null ? [] : [project.title]),
    ...(showsMachine ? [machine.label] : []),
  ].join(" · ");
  const terms = deletedTerms(thread, now, (iso) => formatRelativeTimeLabel(iso, m, now));
  const bringBack = async () => {
    const ref = { environmentId, threadId };
    setIsBusy(true);
    if (await restore([ref])) onRestored({ ref, thread, until: Date.now() + RESTORED_SHOWS_MS });
    setIsBusy(false);
  };
  return (
    <View className="flex-row items-center gap-1 py-3 pl-4 pr-2">
      <View className="min-w-0 flex-1 gap-1 pr-2">
        <Text textRole="body" numberOfLines={2} style={{ writingDirection: textDirection(title) }}>
          {title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {place === "" ? terms : `${place}\n${terms}`}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Restore ${title}`}
        disabled={isBusy}
        hitSlop={8}
        onPress={() => void bringBack()}
        className="rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-40"
      >
        <Text className="font-t3-medium text-xs text-foreground">Restore</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${title} for good`}
        disabled={isBusy}
        onPress={() => deleteForGood([{ ...machine, deleted: [thread] }])}
        className="size-10 items-center justify-center active:opacity-70 disabled:opacity-40"
      >
        <SymbolView
          name="trash"
          size={18}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}

/** Says that a thread is back, and leads to it. */
function RestoredToast({
  restored: { ref, thread, until },
  onDismiss,
}: {
  readonly restored: Restored;
  readonly onDismiss: () => void;
}) {
  const insets = useSafeAreaInsets();
  const openThread = useOpenThread();
  const isListed = useThreadShell(ref) !== null;
  const isOver = useDeadlinePassed(until);
  if (isOver) return null;
  return (
    <View className="absolute inset-x-6 z-50" style={{ bottom: insets.bottom + 12 }}>
      <Toast
        message={restoredTo(thread)}
        {...(isListed ? { action: { label: "Open", onPress: () => openThread(ref) } } : {})}
        dismissMode="swipe"
        onDismiss={onDismiss}
      />
    </View>
  );
}

/** Settings → Recently deleted: the threads of all machines that can come back. */
export function DeletedThreadsRouteScreen() {
  const insets = useSafeAreaInsets();
  const machines = useAtomValue(forkMachines.trashMachinesAtom);
  const deleteForGood = useDeleteForGood();
  const [restored, setRestored] = useState<Restored | null>(null);
  const list = deletedThreads(machines);
  const offline = machines.filter(({ online }) => !online);
  const isLoading = machines.some(({ online, deleted }) => online && deleted === null);
  const isUnknown = offline.length > 0 && offline.length === machines.length;
  const { title, detail, empty } = DELETED_THREADS_LIST;
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {list.length > 0 ? (
          <ListSection footer={detail} separated>
            {list.map(({ machine, thread }) => (
              <DeletedThread
                key={`${machine.environmentId}:${thread.threadId}`}
                machine={machine}
                thread={thread}
                showsMachine={machines.length > 1}
                onRestored={setRestored}
              />
            ))}
          </ListSection>
        ) : isLoading ? (
          <View className="items-center py-16">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : isUnknown ? null : (
          <EmptyState title={empty.title} detail={empty.detail} />
        )}
        {list.length > 1 ? (
          <ListSection>
            <ListActionRow
              icon="trash"
              tone="danger"
              label="Delete all"
              onPress={() => deleteForGood(machines.filter(({ deleted }) => deleted?.length))}
            />
          </ListSection>
        ) : null}
        {offline.length > 0 ? <Hint>{`Not connected: ${machineNames(offline)}`}</Hint> : null}
      </ScreenScrollView>
      {restored === null ? null : (
        <RestoredToast
          key={restored.until}
          restored={restored}
          onDismiss={() => setRestored(null)}
        />
      )}
    </SettingsScreen>
  );
}
