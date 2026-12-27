import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ServerProvider } from "@t3tools/contracts/server";
import { atUpcomingTime, upcomingTime } from "@t3tools/shared/fork/upcomingTime";
import { waitNames, type WaitWords } from "@t3tools/shared/fork/waitText";
import { requireNativeModule } from "expo";
import { Platform } from "react-native";

import { useNowMinuteMs } from "../lib/clock";

/** Android's own switch. Without it, the clock follows the habit of the language. */
export const uses24HourClock = () =>
  Platform.OS === "android"
    ? requireNativeModule<{ is24HourFormat(): boolean }>("T3NativeControls").is24HourFormat()
    : undefined;

const clock = {
  time: (iso: string) => {
    const is24Hour = uses24HourClock();
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
      ...(is24Hour === undefined ? {} : { hourCycle: is24Hour ? "h23" : "h12" }),
    });
  },
};

/** Names a time that comes, alone and inside a sentence. */
export function useTimeWords(): Pick<WaitWords, "time" | "at"> {
  const now = useNowMinuteMs();
  return {
    time: (iso) => upcomingTime(iso, now, clock),
    at: (iso) => atUpcomingTime(iso, now, clock),
  };
}

export const useUpcomingTime = () => useTimeWords().time;

/** Names the accounts of one machine. The model is left out while the thread keeps its own. */
export function useWaitWords(
  providers: ReadonlyArray<ServerProvider>,
  model: string | null,
): WaitWords {
  return {
    ...useTimeWords(),
    ...waitNames(providers, model, resolveProviderInstanceDisplayName),
  };
}
