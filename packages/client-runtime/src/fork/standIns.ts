/** The models of other providers that can take over once every account of one is used up. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkWhenAllUsedUp } from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import type { ForkAccountGroup } from "./accounts.ts";
import type { ForkMachine } from "./machines.ts";

export interface StandIns {
  /** The machine whose model lists the pickers show. */
  readonly environmentId: EnvironmentId;
  /** One account stands for its provider, because a thread takes the next one in its list. */
  readonly accounts: ReadonlyArray<{
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
  }>;
}

/** Taken from the machine that offers the most other providers, or null when none has one. */
export function standInsFor(
  driver: ProviderDriverKind | undefined,
  groups: ReadonlyArray<ForkAccountGroup>,
  machines: ReadonlyArray<Pick<ForkMachine, "environmentId">>,
): StandIns | null {
  const others = groups.filter((group) => group.driver !== driver);
  const [best] = machines
    .map(({ environmentId }) => ({
      environmentId,
      accounts: others.flatMap((other) => {
        const row = other.rows.find(({ places }) =>
          places.some(
            ({ enabled, machine, provider }) =>
              enabled &&
              machine.environmentId === environmentId &&
              provider !== undefined &&
              provider.models.length > 0,
          ),
        );
        return row === undefined ? [] : [{ driver: other.driver, instanceId: row.instanceId }];
      }),
    }))
    .sort((a, b) => b.accounts.length - a.accounts.length);
  return best === undefined || best.accounts.length === 0 ? null : best;
}

/** The chosen model as the pickers know it, or null while none is chosen. */
export function standInSelection(
  standIns: StandIns | null,
  whenAllUsedUp: ForkWhenAllUsedUp | null,
): ModelSelection | null {
  if (whenAllUsedUp?.type !== "goOn") return null;
  const { driver, ...standIn } = whenAllUsedUp.standIn;
  const account = standIns?.accounts.find((other) => other.driver === driver);
  return account === undefined ? null : { instanceId: account.instanceId, ...standIn };
}

/** What a picked model means for the threads. */
export function goOnWith(
  standIns: StandIns | null,
  { instanceId, model, options }: ModelSelection,
): ForkWhenAllUsedUp | null {
  const driver = standIns?.accounts.find((other) => other.instanceId === instanceId)?.driver;
  return driver === undefined
    ? null
    : { type: "goOn", standIn: { driver, model, ...(options === undefined ? {} : { options }) } };
}
