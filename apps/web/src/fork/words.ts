import { upcomingTime } from "@t3tools/client-runtime/fork/upcomingTime";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { WaitWords } from "@t3tools/shared/fork/waitText";

import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { formatShortTimestamp } from "../timestampFormat";

export function useUpcomingTime() {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = Date.parse(useNowMinute());
  return (iso: string) =>
    upcomingTime(iso, now, (clockTime) => formatShortTimestamp(clockTime, timestampFormat));
}

/** Names the accounts of one machine. The model is left out while the thread keeps its own. */
export function useWaitWords(
  providers: ReadonlyArray<ServerProvider>,
  model: string | null,
): WaitWords {
  const time = useUpcomingTime();
  const accountName: WaitWords["accountName"] = (instanceId) => {
    const account = providers.find((provider) => provider.instanceId === instanceId);
    return account === undefined ? instanceId : resolveProviderInstanceDisplayName(account);
  };
  return {
    time,
    accountName,
    selectionName: (selection) => {
      const name = accountName(selection.instanceId);
      if (selection.model === model) return name;
      const entry = providers
        .find((provider) => provider.instanceId === selection.instanceId)
        ?.models.find(({ slug }) => slug === selection.model);
      return `${name} (${entry?.name ?? selection.model})`;
    },
  };
}
