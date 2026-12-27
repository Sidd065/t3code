import type { ServerProvider } from "@t3tools/contracts/server";
import type { WaitWords } from "@t3tools/shared/fork/waitText";

import { resolveProviderInstanceDisplayName } from "../state/providerInstanceDisplay.ts";

/** Names the accounts of one machine. The model is left out while the thread keeps its own. */
export function waitNames(
  providers: ReadonlyArray<ServerProvider>,
  model: string | null,
): Pick<WaitWords, "accountName" | "selectionName"> {
  const accountName: WaitWords["accountName"] = (instanceId) => {
    const account = providers.find((provider) => provider.instanceId === instanceId);
    return account === undefined ? instanceId : resolveProviderInstanceDisplayName(account);
  };
  return {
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
