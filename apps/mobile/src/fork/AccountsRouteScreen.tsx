import { useNavigation } from "@react-navigation/native";
import {
  accountGroups,
  type ForkAccountGroup,
  type ForkAccountRow,
} from "@t3tools/client-runtime/fork/accounts";
import {
  ACCOUNT_ORDERS,
  accountNotes,
  accountSubtitle,
  isAccountOn,
  machineNames,
  movedInOrder,
} from "@t3tools/client-runtime/fork/accountViews";
import { CLAUDE_DRIVER } from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { ownSettings } from "@t3tools/client-runtime/fork/settings";
import {
  goOnWith,
  type StandIns,
  standInSelection,
  standInsFor,
} from "@t3tools/client-runtime/fork/standIns";
import type { ForkAccountListPatch, ForkAccountOrder } from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ReactNode, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { ProviderIcon } from "../components/ProviderIcon";
import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListRow } from "../components/ui/ListRow";
import { ListSection } from "../components/ui/ListSection";
import { RowPressable } from "../components/ui/RowPressable";
import { ScreenScrollView } from "../components/ui/ScreenScrollView";
import { Sheet } from "../components/ui/Sheet";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { SettingsSelectRow } from "../features/settings/components/SettingsSelectRow";
import { pushSettingsPage } from "../features/settings/settings-navigation";
import { useNowMinuteMs } from "../lib/clock";
import { AccountBars, AccountNotes, AccountState } from "./AccountStatus";
import { AccountSheet } from "./AccountSheet";
import { ClaudeTokenSheet } from "./ClaudeTokenSheet";
import { ModelAndEffort, useModelLabel } from "./ModelAndEffort";
import { useChangeForkSettings, useForkMachines } from "./state";
import { useAccountThreads } from "./useAccounts";
import { useUpcomingTime } from "./words";

function AccountListRow({
  row,
  isFirst,
  machines,
  now,
  onPress,
}: {
  readonly row: ForkAccountRow;
  readonly isFirst: boolean;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly now: number;
  readonly onPress: () => void;
}) {
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
  const notes = accountNotes(row, now, useUpcomingTime());
  const { length: threads } = useAccountThreads(row);
  const isOn = isAccountOn(row);
  const about = [
    accountSubtitle(row, machines),
    threads === 0 ? "" : threads === 1 ? "1 thread" : `${threads} threads`,
  ]
    .filter((text) => text !== "")
    .join(" · ");
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[row.name, about].filter((text) => text !== "").join(", ")}
      onPress={onPress}
      android_ripple={{ color: rippleStyle.backgroundColor }}
      unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
      className="bg-grouped-card"
    >
      <View className="gap-3 px-4 py-3">
        <View className="min-h-8 flex-row items-center gap-3">
          <View className={isOn ? undefined : "opacity-45"}>
            <ProviderIcon provider={row.driver} size={22} />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text textRole="body" numberOfLines={1}>
              {row.name}
            </Text>
            <AccountState row={row} isFirst={isFirst} />
            {about === "" ? null : (
              <Text textRole="footnote" className="text-foreground-muted">
                {about}
              </Text>
            )}
          </View>
          <SymbolView
            name="chevron.right"
            size={16}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        </View>
        {isOn ? <AccountBars row={row} now={now} /> : null}
        {isOn ? <AccountNotes notes={notes} /> : null}
      </View>
    </RowPressable>
  );
}

/** Picks the model of another provider that takes over. */
function StandInSheet({
  standIns,
  value,
  onSave,
  onClose,
}: {
  readonly standIns: StandIns;
  readonly value: ModelSelection | null;
  readonly onSave: (value: ModelSelection) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const [picked, setPicked] = useState(value);
  const [isSaving, setIsSaving] = useState(false);
  const [isOpen, setIsOpen] = useState(true);
  const save = async (selection: ModelSelection) => {
    setIsSaving(true);
    const isSaved = await onSave(selection);
    setIsSaving(false);
    if (isSaved) setIsOpen(false);
  };
  return (
    <Sheet
      title="Model that takes over"
      open={isOpen}
      onClose={onClose}
      fullHeight
      dismissDisabled={isSaving}
      confirm={{
        label: "Save",
        disabled: picked === null,
        loading: isSaving,
        onPress: () => (picked === null ? undefined : void save(picked)),
      }}
    >
      <ModelAndEffort
        environmentId={standIns.environmentId}
        instanceIds={standIns.accounts.map(({ instanceId }) => instanceId)}
        value={picked}
        onChange={setPicked}
      />
    </Sheet>
  );
}

/** What a list does once every account is used up: wait, or continue with another provider. */
function WhenAllUsedUpRow({
  group,
  standIns,
  onChange,
}: {
  readonly group: ForkAccountGroup;
  readonly standIns: StandIns | null;
  readonly onChange: (patch: ForkAccountListPatch) => Promise<boolean>;
}) {
  const { whenAllUsedUp } = group.list;
  const [isChoosing, setIsChoosing] = useState(false);
  const selection = standInSelection(standIns, whenAllUsedUp);
  const label = useModelLabel(standIns?.environmentId ?? null, selection);
  const goesOn = whenAllUsedUp.type === "goOn";
  return (
    <>
      <SettingsSelectRow
        label={group.rows.length > 1 ? "When all are used up" : "When it is used up"}
        value={goesOn ? label || whenAllUsedUp.standIn.model : "Wait for the reset"}
        actions={[
          {
            id: "waitForReset",
            title: "Wait for the reset",
            state: goesOn ? "off" : "on",
          },
          {
            id: "goOn",
            title: "Continue with another model…",
            state: goesOn ? "on" : "off",
            attributes: { disabled: standIns === null },
          },
        ]}
        onSelect={(id) => {
          if (id === "goOn") setIsChoosing(true);
          else if (goesOn) void onChange({ whenAllUsedUp: { type: "waitForReset" } });
        }}
      />
      {isChoosing && standIns !== null ? (
        <StandInSheet
          standIns={standIns}
          value={selection}
          onSave={async (picked) => {
            const next = goOnWith(standIns, picked);
            return next !== null && (await onChange({ whenAllUsedUp: next }));
          }}
          onClose={() => setIsChoosing(false)}
        />
      ) : null}
    </>
  );
}

function AccountGroup({
  group,
  groups,
  machines,
  now,
}: {
  readonly group: ForkAccountGroup;
  readonly groups: ReadonlyArray<ForkAccountGroup>;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly now: number;
}) {
  const changeSettings = useChangeForkSettings();
  const change = (patch: ForkAccountListPatch) =>
    changeSettings({ accounts: { [group.driver]: patch } });
  const [opened, setOpened] = useState<ForkAccountRow | null>(null);
  const [withNewToken, setWithNewToken] = useState<ForkAccountRow | null>(null);
  const { rows, list } = group;
  const usable = rows.filter(isAccountOn);
  const first = usable.length > 1 ? usable.find(({ room }) => room.kind === "ready") : undefined;
  // A first reading can give the row another key, and a removed account still has to leave the screen.
  const shown =
    opened === null
      ? null
      : (rows.find(({ key }) => key === opened.key) ??
        rows.find(({ instanceId }) => instanceId === opened.instanceId) ??
        opened);
  return (
    <>
      <ListSection title={group.name} separated>
        {rows.map((row) => (
          <AccountListRow
            key={row.key}
            row={row}
            isFirst={row === first}
            machines={machines}
            now={now}
            onPress={() => setOpened(row)}
          />
        ))}
        {usable.length > 1 ? (
          <SettingsSelectRow
            label="Used first"
            value={ACCOUNT_ORDERS[list.order]}
            actions={(Object.keys(ACCOUNT_ORDERS) as Array<ForkAccountOrder>).map((order) => ({
              id: order,
              title: ACCOUNT_ORDERS[order],
              state: order === list.order ? "on" : "off",
            }))}
            onSelect={(order) =>
              // The order on screen is where the owner's own one starts.
              void change({
                order: order as ForkAccountOrder,
                instanceIds: rows.map(({ instanceId }) => instanceId),
              })
            }
          />
        ) : null}
        <WhenAllUsedUpRow
          group={group}
          standIns={standInsFor(group.driver, groups, machines)}
          onChange={change}
        />
      </ListSection>
      {shown === null ? null : (
        <AccountSheet
          row={shown}
          place={
            usable.length > 1 && usable.includes(shown)
              ? { index: rows.indexOf(shown), count: rows.length }
              : null
          }
          isFirst={shown === first}
          machines={machines}
          onPlace={(index) =>
            void change({ order: "fixed", instanceIds: movedInOrder(rows, shown, index) })
          }
          onNewToken={() => setWithNewToken(shown)}
          onClose={() => setOpened(null)}
        />
      )}
      {withNewToken === null ? null : (
        <ClaudeTokenSheet
          machines={machines}
          row={withNewToken}
          onClose={() => setWithNewToken(null)}
        />
      )}
    </>
  );
}

/** Machines that got their own settings before they were connected to the others. */
function MachinesApart({ apart }: { readonly apart: ReadonlyArray<ForkMachine> }) {
  const changeSettings = useChangeForkSettings();
  if (apart.length === 0) return null;
  return (
    <ListSection>
      <ListActionRow
        icon="arrow.clockwise"
        label="Use these settings there too"
        description={
          apart.length === 1
            ? `${machineNames(apart)} has settings of its own`
            : `${machineNames(apart)} have settings of their own`
        }
        onPress={() =>
          void changeSettings(
            {},
            apart.map(({ environmentId }) => environmentId),
          )
        }
      />
    </ListSection>
  );
}

const Hint = ({ children }: { readonly children: ReactNode }) => (
  <Text textRole="footnote" className="px-4 text-foreground-muted">
    {children}
  </Text>
);

function Accounts() {
  const machines = useForkMachines();
  const now = useNowMinuteMs();
  const navigation = useNavigation();
  const [isAdding, setIsAdding] = useState(false);
  const own = ownSettings(machines);
  if (own === null) {
    const isConnecting = machines.some(({ online, config }) => online && config === null);
    return (
      <Hint>
        {isConnecting
          ? "Loading…"
          : "Accounts show up as soon as one of your machines is connected."}
      </Hint>
    );
  }
  const groups = accountGroups({ machines, settings: own.settings, now });
  const offline = machines.filter(({ online }) => !online);
  const known = machines.filter(({ settings }) => settings !== null);
  return (
    <>
      <Hint>
        A thread stays on its account until that is used up. Then it continues with the next one, in
        the same conversation.
      </Hint>
      <MachinesApart
        apart={machines.filter(({ environmentId }) => own.apart.includes(environmentId))}
      />
      {groups.map((group) => (
        <AccountGroup key={group.driver} group={group} groups={groups} machines={known} now={now} />
      ))}
      <ListSection separated>
        <ListActionRow
          icon="plus"
          label="Add Claude account"
          description="With a setup token, on all your machines"
          onPress={() => setIsAdding(true)}
        />
        <ListRow
          icon="timer"
          label="When you don't answer"
          description="How long a thread waits for you before it continues"
          onPress={() => pushSettingsPage(navigation, "SettingsThreads")}
        />
      </ListSection>
      {offline.length === 0 ? null : <Hint>{`Not connected: ${machineNames(offline)}`}</Hint>}
      {isAdding ? (
        <ClaudeTokenSheet
          machines={known}
          names={groups
            .filter(({ driver }) => driver === CLAUDE_DRIVER)
            .flatMap(({ rows }) => rows.map(({ name }) => name))}
          onClose={() => setIsAdding(false)}
        />
      ) : null}
    </>
  );
}

/** Settings → Accounts: what is left where, and which account threads use next. */
export function AccountsRouteScreen() {
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title="Accounts">
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Accounts />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
