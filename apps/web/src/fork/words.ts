import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ServerProvider } from "@t3tools/contracts/server";
import { atUpcomingTime, upcomingTime } from "@t3tools/shared/fork/upcomingTime";
import { waitNames, type WaitWords } from "@t3tools/shared/fork/waitText";

import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { formatShortTimestamp } from "../timestampFormat";

/** Names a time that comes, alone and inside a sentence. */
export function useTimeWords(): Pick<WaitWords, "time" | "at"> {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = Date.parse(useNowMinute());
  const clock = { time: (iso: string) => formatShortTimestamp(iso, timestampFormat) };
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
