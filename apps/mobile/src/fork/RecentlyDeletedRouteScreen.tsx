import { useAtomValue } from "@effect/atom-react";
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
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ForkDeletedFile } from "@t3tools/contracts/fork/files";
import type { ForkDeletedThread } from "@t3tools/contracts/fork/trash";
import { fileBasename } from "@t3tools/shared/path";
import { textDirection } from "@t3tools/shared/textDirection";
import { useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PierreEntryIcon } from "../components/PierreEntryIcon";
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
import { cn } from "../lib/cn";
import { scopedThreadKey } from "../lib/scopedEntities";
import { useProject, useThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { clearComposerDraft } from "../state/use-composer-drafts";
import { useRestoreThreads } from "./deletedThreads";
import { fileActions } from "./fileActions";
import { Hint } from "./Hint";
import { forkMachines } from "./machines";
import { useActOnMachines } from "./state";

const RESTORED_SHOWS_MS = 5_000;
/** Somebody can delete hundreds of files at once. */
const FILES_SHOWN = 30;

interface Restored {
  readonly text: string;
  /** Null for a file, which has no page of its own to open. */
  readonly thread: ScopedThreadRef | null;
  readonly until: number;
}

type OnRestored = (text: string, thread: ScopedThreadRef | null) => void;

/** Something that can come back, with the two buttons that decide about it. */
function DeletedRow({
  name,
  icon,
  place,
  isPath = false,
  machine,
  terms,
  onRestore,
  onDelete,
}: {
  readonly name: string;
  readonly icon?: ReactNode;
  /** Its project or folder. */
  readonly place: string | null;
  /** The end of a path says the most. */
  readonly isPath?: boolean;
  /** Null when there is only one. */
  readonly machine: string | null;
  /** Since when it is gone, and how long it can come back. */
  readonly terms: string;
  readonly onRestore: () => Promise<void>;
  readonly onDelete: () => void;
}) {
  const [isBusy, setIsBusy] = useState(false);
  const bringBack = async () => {
    setIsBusy(true);
    await onRestore();
    setIsBusy(false);
  };
  return (
    <View className="flex-row items-center gap-1 py-3 pl-4 pr-2">
      {icon === undefined ? null : <View className="w-7">{icon}</View>}
      <View className="min-w-0 flex-1 gap-1 pr-2">
        <Text textRole="body" numberOfLines={2} style={{ writingDirection: textDirection(name) }}>
          {name}
        </Text>
        <View className="flex-row">
          {place === null ? null : (
            <Text
              textRole="footnote"
              numberOfLines={1}
              ellipsizeMode={isPath ? "head" : "tail"}
              className="shrink text-foreground-muted"
            >
              {place}
            </Text>
          )}
          {machine === null ? null : (
            <Text
              textRole="footnote"
              numberOfLines={1}
              className={cn("text-foreground-muted", isPath ? "max-w-[50%]" : "max-w-[75%]")}
            >
              {place === null ? machine : ` · ${machine}`}
            </Text>
          )}
        </View>
        <Text textRole="footnote" className="text-foreground-muted">
          {terms}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Restore ${name}`}
        disabled={isBusy}
        hitSlop={8}
        onPress={() => void bringBack()}
        className="rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-40"
      >
        <Text className="font-t3-medium text-xs text-foreground">Restore</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${name} for good`}
        disabled={isBusy}
        onPress={onDelete}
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

/** Asks first, because nothing brings these threads back. */
function useDeleteThreadsForGood() {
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
  readonly onRestored: OnRestored;
}) {
  const { environmentId } = machine;
  const { projectId, threadId, title } = thread;
  const m = useMessages();
  const now = useNowMinuteMs();
  const project = useProject({ environmentId, projectId });
  const restore = useRestoreThreads();
  const deleteForGood = useDeleteThreadsForGood();
  return (
    <DeletedRow
      name={title}
      place={project?.title ?? null}
      machine={showsMachine ? machine.label : null}
      terms={deletedTerms(thread, now, (iso) => formatRelativeTimeLabel(iso, m, now))}
      onRestore={async () => {
        const ref = { environmentId, threadId };
        if (await restore([ref])) onRestored(restoredTo(thread), ref);
      }}
      onDelete={() => deleteForGood([{ ...machine, deleted: [thread] }])}
    />
  );
}

function useDeleteFilesForGood() {
  const actOn = useActOnMachines(NOT_DELETED);
  const deleteForGood = useAtomCommand(forkMachines.deleteFilesForGood, { reportFailure: false });
  return (machines: ReadonlyArray<TrashMachine>) =>
    Dialog.confirm({
      ...forGoodQuestion(
        machines.flatMap(({ files }) => files ?? []),
        true,
      ),
      confirmText: "Delete",
      destructive: true,
      onConfirm: () =>
        void actOn(machines, ({ environmentId, files }) =>
          deleteForGood({ environmentId, input: { ids: (files ?? []).map(({ id }) => id) } }),
        ),
    });
}

function DeletedFile({
  machine,
  file,
  showsMachine,
  onRestored,
}: {
  readonly machine: TrashMachine;
  readonly file: ForkDeletedFile;
  readonly showsMachine: boolean;
  readonly onRestored: OnRestored;
}) {
  const { environmentId } = machine;
  const { id, path, kind } = file;
  const m = useMessages();
  const now = useNowMinuteMs();
  const actOn = useActOnMachines(NOT_RESTORED);
  const { restoreFiles } = forkMachines.fileCommands;
  const restore = useAtomCommand(restoreFiles, { reportFailure: false });
  const deleteForGood = useDeleteFilesForGood();
  return (
    <DeletedRow
      name={fileBasename(path)}
      icon={<PierreEntryIcon path={path} kind={kind} size={18} />}
      place={folderOf(path)}
      isPath
      machine={showsMachine ? machine.label : null}
      terms={deletedFileTerms(file, now, (iso) => formatRelativeTimeLabel(iso, m, now))}
      onRestore={async () => {
        await actOn([machine], async () => {
          const result = await restore({ environmentId, input: { ids: [id] } });
          const [place] = result._tag === "Success" ? result.value.paths : [];
          if (place !== undefined) {
            fileActions.changed(environmentId);
            onRestored(restoredFileText(place), null);
          }
          return result;
        });
      }}
      onDelete={() => deleteForGood([{ ...machine, files: [file] }])}
    />
  );
}

/** Says that something is back, and leads to it. */
function RestoredToast({
  restored: { text, thread, until },
  onDismiss,
}: {
  readonly restored: Restored;
  readonly onDismiss: () => void;
}) {
  const insets = useSafeAreaInsets();
  const openThread = useOpenThread();
  const isListed = useThreadShell(thread) !== null;
  const isOver = useDeadlinePassed(until);
  if (isOver) return null;
  return (
    <View className="absolute inset-x-6 z-50" style={{ bottom: insets.bottom + 12 }}>
      <Toast
        message={text}
        {...(thread !== null && isListed
          ? { action: { label: "Open", onPress: () => openThread(thread) } }
          : {})}
        dismissMode="swipe"
        onDismiss={onDismiss}
      />
    </View>
  );
}

/** Settings → Recently deleted: what was deleted on all machines and can come back. */
export function RecentlyDeletedRouteScreen() {
  const insets = useSafeAreaInsets();
  const machines = useAtomValue(forkMachines.trashMachinesAtom);
  const deleteThreads = useDeleteThreadsForGood();
  const deleteFiles = useDeleteFilesForGood();
  const [showsAllFiles, setShowsAllFiles] = useState(false);
  const [restored, setRestored] = useState<Restored | null>(null);
  const threads = deletedThreads(machines);
  const files = deletedFiles(machines);
  const shownFiles = showsAllFiles ? files : files.slice(0, FILES_SHOWN);
  const showsMachine = machines.length > 1;
  const offline = machines.filter(({ online }) => !online);
  const isLoading = machines.some(
    ({ online, deleted, files: onDisk }) => online && (deleted === null || onDisk === null),
  );
  const isUnknown = offline.length > 0 && offline.length === machines.length;
  const { title, empty } = RECENTLY_DELETED;
  const onRestored: OnRestored = (text, thread) =>
    setRestored({ text, thread, until: Date.now() + RESTORED_SHOWS_MS });
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {threads.length > 0 ? (
          <ListSection
            title={RECENTLY_DELETED.threads.title}
            footer={RECENTLY_DELETED.threads.detail}
            separated
          >
            {threads.map(({ machine, thread }) => (
              <DeletedThread
                key={`${machine.environmentId}:${thread.threadId}`}
                machine={machine}
                thread={thread}
                showsMachine={showsMachine}
                onRestored={onRestored}
              />
            ))}
            {threads.length > 1 ? (
              <ListActionRow
                key="all"
                icon="trash"
                tone="danger"
                label="Delete all threads"
                onPress={() => deleteThreads(machines.filter(({ deleted }) => deleted?.length))}
              />
            ) : null}
          </ListSection>
        ) : null}
        {files.length > 0 ? (
          <ListSection
            title={RECENTLY_DELETED.files.title}
            footer={RECENTLY_DELETED.files.detail}
            separated
          >
            {shownFiles.map(({ machine, file }) => (
              <DeletedFile
                key={`${machine.environmentId}:${file.id}`}
                machine={machine}
                file={file}
                showsMachine={showsMachine}
                onRestored={onRestored}
              />
            ))}
            {shownFiles.length < files.length ? (
              <ListActionRow
                key="more"
                label={`Show all ${files.length} files`}
                onPress={() => setShowsAllFiles(true)}
              />
            ) : null}
            {files.length > 1 ? (
              <ListActionRow
                key="all"
                icon="trash"
                tone="danger"
                label="Delete all files"
                onPress={() => deleteFiles(machines.filter((machine) => machine.files?.length))}
              />
            ) : null}
          </ListSection>
        ) : null}
        {threads.length + files.length > 0 ? null : isLoading ? (
          <View className="items-center py-16">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : isUnknown ? null : (
          <EmptyState title={empty.title} detail={empty.detail} />
        )}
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
