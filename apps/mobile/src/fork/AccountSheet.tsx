import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import {
  accountNotes,
  accountSubtitle,
  accountThreadState,
  isAccountOn,
  machineNames,
  removalText,
  signedOutPlace,
} from "@t3tools/client-runtime/fork/accountViews";
import { changeAccount, hasClaudeToken } from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import * as Dialog from "../components/ui/Dialog";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListRow } from "../components/ui/ListRow";
import { ListSection } from "../components/ui/ListSection";
import { ListToggleRow } from "../components/ui/ListToggleRow";
import { Sheet } from "../components/ui/Sheet";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { SettingsSelectRow } from "../features/settings/components/SettingsSelectRow";
import { pushSettingsPage } from "../features/settings/settings-navigation";
import { useOpenThread } from "../features/threads/thread-inspector-navigation";
import { useNowMinuteMs } from "../lib/clock";
import { AccountBars, AccountNotes, AccountState } from "./AccountStatus";
import { forkMachines } from "./machines";
import { openMoveThreads } from "./sheets";
import { useAccountThreads, useChangeAccount, useCheckAccount } from "./useAccounts";
import { useTimeWords } from "./words";

const SHOWN_AT_FIRST = 5;

function Limits({
  row,
  machines,
}: {
  readonly row: ForkAccountRow;
  readonly machines: ReadonlyArray<ForkMachine>;
}) {
  const m = useMessages();
  const now = useNowMinuteMs();
  const { time } = useTimeWords();
  const { isChecking, needsMessage, check } = useCheckAccount(row);
  const { machine, provider } = row.newest;
  const limits = provider?.usageLimits;
  const notes = accountNotes(row, now, time);
  const isRead = limits !== undefined && limits.windows.length > 0;
  const problem = isRead ? undefined : limits?.unavailable?.message;
  if (!isRead && problem === undefined && notes.length === 0) return null;
  const readAt = isRead ? `Read ${formatRelativeTimeLabel(limits.checkedAt, m, now)}` : null;
  return (
    <ListSection title="Limits" separated>
      <View className="gap-3 px-4 py-3">
        <AccountBars row={row} now={now} />
        {problem === undefined ? null : (
          <Text textRole="footnote" className="text-foreground-muted">
            {problem}
          </Text>
        )}
        <AccountNotes notes={notes} />
      </View>
      <ListActionRow
        icon="arrow.clockwise"
        label="Check now"
        description={[
          readAt === null || machines.length < 2 ? readAt : `${readAt} on ${machine.label}`,
          needsMessage ? "Sends a one-word message" : null,
        ]
          .filter((text) => text !== null)
          .join(" · ")}
        loading={isChecking}
        onPress={() => void check()}
      />
    </ListSection>
  );
}

function ThreadRow({
  thread,
  onOpen,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly onOpen: () => void;
}) {
  const { at } = useTimeWords();
  const waits = useAtomValue(forkMachines.waitsAtom(thread.environmentId));
  const state = accountThreadState(thread, waits, at);
  return (
    <ListRow
      label={thread.title}
      {...(state === "" ? {} : { description: state })}
      onPress={onOpen}
    />
  );
}

/** One account with its limits and threads, and everything that can be changed about it. */
export function AccountSheet({
  row,
  place,
  isFirst,
  machines,
  onPlace,
  onNewToken,
  onClose,
}: {
  readonly row: ForkAccountRow;
  /** Where it stands in the order of use, or null when there is nothing to order. */
  readonly place: { readonly index: number; readonly count: number } | null;
  readonly isFirst: boolean;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly onPlace: (index: number) => void;
  readonly onNewToken: () => void;
  readonly onClose: () => void;
}) {
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const change = useChangeAccount(row);
  const threads = useAccountThreads(row);
  const [showsAll, setShowsAll] = useState(false);
  const [isChanging, setIsChanging] = useState(false);
  /** What opens after the sheet, which has to leave the screen before. */
  const [next, setNext] = useState<{ readonly open: () => void } | null>(null);
  const leaveTo = (open: () => void) => setNext({ open });

  const isOn = isAccountOn(row);
  const signedOut = signedOutPlace(row);
  const subtitle = accountSubtitle(row, machines);
  const shown = showsAll ? threads : threads.slice(0, SHOWN_AT_FIRST);
  const openSettingsOf = (machine: ForkMachine) =>
    leaveTo(() =>
      pushSettingsPage(navigation, "SettingsProvider", {
        environmentId: machine.environmentId,
        instanceId: row.instanceId,
      }),
    );
  const save = async (mutation: Parameters<typeof change>[0]) => {
    setIsChanging(true);
    const isSaved = await change(mutation);
    setIsChanging(false);
    return isSaved;
  };
  const rename = () =>
    Dialog.prompt({
      title: "Rename account",
      initialValue: row.name,
      confirmText: "Save",
      onConfirm: (value) => {
        const displayName = value.trim();
        if (displayName === "" || displayName === row.name) return;
        void save((account) => changeAccount(row, account, { displayName }));
      },
    });
  const moveThreads = () => leaveTo(() => openMoveThreads({ type: "account", row }));
  const remove = async () => {
    if (await save(() => ({ operation: "remove", instanceId: row.instanceId }))) {
      leaveTo(() => undefined);
    }
  };
  const askToRemove = () => {
    const message = removalText(row, threads);
    Dialog.confirm(
      threads.length > 0
        ? { title: `Remove ${row.name}?`, message, confirmText: "Move…", onConfirm: moveThreads }
        : {
            title: `Remove ${row.name}?`,
            message,
            confirmText: "Remove",
            destructive: true,
            onConfirm: () => void remove(),
          },
    );
  };

  return (
    <Sheet
      title={row.name}
      open={next === null}
      onClose={() => {
        onClose();
        next?.open();
      }}
      fullHeight
    >
      <SheetFormScrollView>
        <View className="gap-1 px-4">
          <AccountState row={row} isFirst={isFirst} />
          {subtitle === "" ? null : (
            <Text textRole="footnote" className="text-foreground-muted">
              {subtitle}
            </Text>
          )}
        </View>
        {signedOut === null ? null : (
          <ListSection>
            {hasClaudeToken(signedOut) ? (
              <ListActionRow icon="key" label="New token…" onPress={() => leaveTo(onNewToken)} />
            ) : (
              <ListRow
                icon="key"
                label="Sign in…"
                onPress={() => openSettingsOf(signedOut.machine)}
              />
            )}
          </ListSection>
        )}
        {isOn ? <Limits row={row} machines={machines} /> : null}
        <ListSection
          title={threads.length === 1 ? "1 thread" : `${threads.length || "No"} threads`}
          separated
        >
          {shown.map((thread) => (
            <ThreadRow
              key={`${thread.environmentId}:${thread.id}`}
              thread={thread}
              onOpen={() =>
                leaveTo(() =>
                  openThread({ environmentId: thread.environmentId, threadId: thread.id }),
                )
              }
            />
          ))}
          {threads.length > shown.length ? (
            <ListActionRow
              label={`Show ${threads.length - shown.length} more`}
              onPress={() => setShowsAll(true)}
            />
          ) : null}
          <ListActionRow
            icon="arrow.left.arrow.right"
            label="Move its threads…"
            description="Also the settled ones"
            onPress={moveThreads}
          />
        </ListSection>
        <ListSection separated>
          <ListToggleRow
            label="Use this account"
            {...(isOn && threads.length > 0
              ? { description: "Without it, its threads need another one" }
              : {})}
            value={isOn}
            disabled={isChanging}
            onValueChange={(enabled) =>
              void save((account) => changeAccount(row, account, { enabled }))
            }
          />
          {place === null ? null : (
            <SettingsSelectRow
              label="Place in the order"
              value={`${place.index + 1} of ${place.count}`}
              actions={Array.from({ length: place.count }, (_, index) => ({
                id: String(index),
                title: String(index + 1),
                state: index === place.index ? "on" : "off",
              }))}
              onSelect={(index) => onPlace(Number(index))}
            />
          )}
        </ListSection>
        <ListSection separated>
          {row.places.some(hasClaudeToken) && signedOut === null ? (
            <ListActionRow
              icon="key"
              label={
                row.missingOn.length === 0 ? "New token…" : `Add on ${machineNames(row.missingOn)}…`
              }
              onPress={() => leaveTo(onNewToken)}
            />
          ) : null}
          <ListActionRow icon="pencil" label="Rename…" disabled={isChanging} onPress={rename} />
          <ListRow
            icon="gearshape"
            label="All settings"
            onPress={() => openSettingsOf(row.newest.machine)}
          />
          {row.newest.instance.isDefault ? null : (
            <ListActionRow
              icon="trash"
              tone="danger"
              label="Remove…"
              disabled={isChanging}
              onPress={askToRemove}
            />
          )}
        </ListSection>
      </SheetFormScrollView>
    </Sheet>
  );
}
