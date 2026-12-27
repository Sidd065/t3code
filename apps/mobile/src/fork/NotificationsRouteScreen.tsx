import { useAtomValue } from "@effect/atom-react";
import type { PushState } from "@t3tools/client-runtime/fork/push";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ListActionRow } from "../components/ui/ListActionRow";
import { ListSection } from "../components/ui/ListSection";
import { ListToggleRow } from "../components/ui/ListToggleRow";
import { ScreenScrollView } from "../components/ui/ScreenScrollView";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { SettingsNotificationsRouteScreen } from "../features/settings/SettingsNotificationsRouteScreen";
import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";
import { useAtomCommand } from "../state/use-atom-command";
import {
  askForPermission,
  batteryFreeAtom,
  forkNotifications,
  forkPush,
  openAndroidSettings,
  permissionAtom,
} from "./notifications";
import { useForkMachines } from "./state";

function stateText(state: PushState | undefined) {
  if (state === undefined) return { description: "Connecting…" };
  if (state.kind === "on") return { description: "On" };
  return {
    problem:
      state.kind === "noKey"
        ? "Cannot send: this machine has no Firebase key"
        : `Did not work: ${state.reason}`,
  };
}

function MachineRow({
  name,
  state,
  onTest,
}: {
  readonly name: string;
  readonly state: { readonly description?: string; readonly problem?: string };
  readonly onTest: () => Promise<string | null>;
}) {
  const [isTesting, setIsTesting] = useState(false);
  const [outcome, setOutcome] = useState<{ readonly refusal: string | null } | null>(null);
  const test = async () => {
    setIsTesting(true);
    setOutcome({ refusal: await onTest() });
    setIsTesting(false);
  };
  const shown =
    outcome === null
      ? state
      : outcome.refusal === null
        ? { description: "A test is on its way" }
        : { problem: outcome.refusal };
  return <ListActionRow label={name} {...shown} loading={isTesting} onPress={() => void test()} />;
}

function Machines({ test }: { readonly test: (machineId: string) => Promise<string | null> }) {
  const machines = useForkMachines();
  const states = useAtomValue(forkPush.statesAtom);
  const connected = useAtomValue(forkPush.sessionsAtom);
  if (machines.length === 0) return null;
  return (
    <ListSection
      title="Machines"
      footer="Tap a machine and it sends you a test. Notifications come from the machines themselves, also while the app is closed."
      separated
    >
      {machines.map(({ environmentId, label, online }) => (
        <MachineRow
          key={environmentId}
          name={label}
          state={
            connected.some(({ id }) => id === environmentId)
              ? stateText(states.get(environmentId))
              : { description: online ? "Its server has no notifications" : "Not connected" }
          }
          onTest={() => test(environmentId)}
        />
      ))}
    </ListSection>
  );
}

function Notifications({
  native: { test, askForBattery },
}: {
  readonly native: NonNullable<typeof forkNotifications>;
}) {
  const permission = useAtomValue(permissionAtom);
  const isBatteryFree = useAtomValue(batteryFreeAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  if (permission === null || !AsyncResult.isSuccess(preferences)) return null;
  if (permission !== "on") {
    return (
      <ListSection footer="When an agent has a question, a thread stopped or a turn is finished. You can answer in the notification, also while the app is closed.">
        <ListActionRow
          icon="bell.badge"
          label="Turn on notifications"
          onPress={() =>
            void (permission === "canAsk" ? askForPermission() : openAndroidSettings())
          }
        />
      </ListSection>
    );
  }
  return (
    <>
      <ListSection separated>
        <ListToggleRow
          label="When a turn is finished"
          description="Questions and stopped threads always notify"
          value={preferences.value.notificationsOnlyWhenNeeded !== true}
          onValueChange={(isOn) => void savePreferences({ notificationsOnlyWhenNeeded: !isOn })}
        />
        <ListActionRow
          label="Sound, lock screen, off"
          description="In Android's settings"
          onPress={() => void openAndroidSettings()}
        />
        {isBatteryFree ? null : (
          <ListActionRow
            label="Let the app work at any time"
            description="Android can hold answers back while it saves battery"
            onPress={askForBattery}
          />
        )}
      </ListSection>
      <Machines test={test} />
    </>
  );
}

/** Settings → Notifications. iOS has no notifications of the fork, and keeps T3 Code's page. */
export function NotificationsRouteScreen() {
  return forkNotifications === null ? (
    <SettingsNotificationsRouteScreen />
  ) : (
    <ForkNotificationsScreen native={forkNotifications} />
  );
}

function ForkNotificationsScreen(props: Parameters<typeof Notifications>[0]) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={gt`Notifications`}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Notifications {...props} />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
