/**
 * Every machine sends its notifications itself, through Firebase, and the native module
 * `fork-notifications` shows and answers them, also while the app is closed.
 */
import {
  createForkPush,
  type PushMachine,
  type PushPhone,
  type PushWishes,
} from "@t3tools/client-runtime/fork/push";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Linking, Platform } from "react-native";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { subscribeAppActive } from "../lib/appState";
import { makePermissionStatusAtom } from "../lib/permissionStatusAtom";
import { appAtomRegistry } from "../state/atom-registry";
import { mobilePreferencesAtom } from "../state/preferences";
import { environmentPresentations } from "../state/presentation";
import { foregroundReturnsAtom } from "../state/threads";
import { forkMachines } from "./machines";
import { uses24HourClock } from "./words";

interface ForkNotifications extends Pick<PushPhone, "readToken"> {
  readonly setMachines: (
    scheme: string,
    machines: ReadonlyArray<PushMachine>,
  ) => ReturnType<PushPhone["setMachines"]>;
  /** Null once a test is on its way, or else why it is not. */
  readonly test: (machineId: string) => Promise<string | null>;
  readonly setThreadOnScreen: (machineId: string | null, threadId: string | null) => void;
  readonly isBatteryFree: () => boolean;
  readonly askForBattery: () => void;
}

/** Null on iOS, where the fork has no notifications. */
export const forkNotifications =
  Platform.OS === "android"
    ? requireOptionalNativeModule<ForkNotifications>("ForkNotifications")
    : null;

export const forkPush = createForkPush(connectionAtomRuntime, {
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationsAtom: environmentPresentations.presentationsAtom,
  hasForkAtom: forkMachines.hasForkAtom,
});

/** Android calls a permission that nobody was asked for denied too, so "canAsk" is all it tells. */
type Permission = "on" | "canAsk" | "off";
const permissionOf = (status: Notifications.NotificationPermissionsStatus): Permission =>
  status.granted ? "on" : status.canAskAgain ? "canAsk" : "off";

/** Android's switch for the app is the only one. Null until it was read. */
export const permissionAtom = makePermissionStatusAtom<Permission | null>({
  label: "fork:notifications:permission",
  initial: null,
  read: async () => permissionOf(await Notifications.getPermissionsAsync()),
});

export async function askForPermission() {
  const status = await Notifications.requestPermissionsAsync();
  appAtomRegistry.set(permissionAtom, permissionOf(status));
}

/** Whether Android lets the app work at any time instead of saving battery. */
export const batteryFreeAtom = makePermissionStatusAtom<boolean>({
  label: "fork:notifications:battery",
  initial: true,
  read: async () => forkNotifications?.isBatteryFree() ?? true,
});

export const openAndroidSettings = () =>
  Linking.sendIntent("android.settings.APP_NOTIFICATION_SETTINGS", [
    {
      key: "android.provider.extra.APP_PACKAGE",
      value: Constants.expoConfig?.android?.package ?? "",
    },
  ]);

const wishesAtom = Atom.make((get): PushWishes | null => {
  // The time zone or the clock can have changed while the app was away.
  get(foregroundReturnsAtom);
  const permission = get(permissionAtom);
  const preferences = get(mobilePreferencesAtom);
  if (permission === null || !AsyncResult.isSuccess(preferences)) return null;
  return {
    on: permission === "on",
    finished: preferences.value.notificationsOnlyWhenNeeded !== true,
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    hour12: !uses24HourClock(),
  };
}).pipe(Atom.withLabel("fork:notifications:wishes"));

const isMissingPermissionAtom = Atom.make(
  (get) => get(permissionAtom) === "canAsk" && get(forkPush.sessionsAtom).length > 0,
).pipe(Atom.withLabel("fork:notifications:missing-permission"));

export function startNotifications() {
  if (forkNotifications === null) return () => undefined;
  const { setMachines, readToken } = forkNotifications;
  const scheme = [Constants.expoConfig?.scheme ?? ""].flat()[0] ?? "";
  const registration = forkPush.keepRegistered(
    appAtomRegistry,
    { setMachines: (machines) => setMachines(scheme, machines), readToken },
    wishesAtom,
  );
  let hasAsked = false;
  const stops = [
    registration.stop,
    subscribeAppActive(registration.refresh),
    // Once per start. After the second refusal Android itself keeps the app from asking.
    appAtomRegistry.subscribe(
      isMissingPermissionAtom,
      (isMissing) => {
        if (!isMissing || hasAsked) return;
        hasAsked = true;
        askForPermission().catch(() => undefined);
      },
      { immediate: true },
    ),
  ];
  return () => stops.forEach((stop) => stop());
}

export const routeOnTopAtom = Atom.make("").pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:route-on-top"),
);

/** The thread that is open needs no notification. */
export function setPageOnScreen(address: string, routeOnTop = "") {
  appAtomRegistry.set(routeOnTopAtom, routeOnTop);
  // What a page keeps for itself follows a question mark.
  const [pathname = ""] = address.split("?");
  const [, machine, thread] = /^\/threads\/([^/]+)\/([^/]+)(?:\/|$)/.exec(pathname) ?? [];
  if (machine === undefined || thread === undefined) {
    forkNotifications?.setThreadOnScreen(null, null);
  } else {
    forkNotifications?.setThreadOnScreen(decodeURIComponent(machine), decodeURIComponent(thread));
  }
}
