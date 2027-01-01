import type { ForkAccountList } from "@t3tools/contracts/fork/accounts";
import type { ForkSettings, ForkSettingsPatch } from "@t3tools/contracts/fork/settings";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import { DEFAULT_ACCOUNT_LIST } from "./accounts.ts";

/** The settings after a change: a server saves them, a client passes them on to other machines. */
export function patchedSettings(before: ForkSettings, patch: ForkSettingsPatch): ForkSettings {
  const accounts: Record<ProviderDriverKind, ForkAccountList> =
    patch.replace === true ? {} : { ...before.accounts };
  for (const [key, change] of Object.entries(patch.accounts ?? {})) {
    const driver = key as ProviderDriverKind;
    accounts[driver] = { ...(accounts[driver] ?? DEFAULT_ACCOUNT_LIST), ...change };
  }
  const shared = patch.shared ?? before.shared;
  // An older client offers only rejection. A timer it enables or changes must never
  // inherit approval from a previous choice it couldn't display.
  const legacyTimer =
    patch.replace === true &&
    patch.waits?.permissionAction === undefined &&
    patch.waits?.permissionRequest != null &&
    patch.waits.permissionRequest !== before.waits.permissionRequest &&
    before.waits.permissionAction === "approve";
  return {
    ...(shared === undefined ? {} : { shared }),
    // A wait that an older machine does not know keeps its own length, also in a copy.
    waits: {
      ...before.waits,
      ...patch.waits,
      ...(legacyTimer ? { permissionAction: "reject" } : {}),
    },
    accounts,
  };
}
