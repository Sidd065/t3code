/** The accounts of all machines, one row for each account however many machines have it. */
import type { ForkAccountList, ForkAccountMark } from "@t3tools/contracts/fork/accounts";
import type { ForkSettings } from "@t3tools/contracts/fork/settings";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  accountRoom,
  type AccountRoom,
  DEFAULT_ACCOUNT_LIST,
  inOrder,
  newestMark,
} from "@t3tools/shared/fork/accounts";

import { remainingPercent, windowLimitsModel } from "@t3tools/shared/usageLimits";

import { providerClients } from "../providerClients.ts";
import {
  deriveProviderInstanceRows,
  type ProviderInstanceRow,
  resolveProviderInstanceEnablement,
} from "../providerInstanceSettings.ts";
import { resolveProviderInstanceDisplayName } from "../state/providerInstanceDisplay.ts";
import type { ForkMachine } from "./machines.ts";

/** The account on one machine. */
export interface ForkAccountPlace {
  readonly machine: ForkMachine;
  readonly instance: ProviderInstanceRow;
  /** Undefined until the machine checked the account for the first time. */
  readonly provider: ServerProvider | undefined;
  readonly enabled: boolean;
}

export interface ForkAccountRow {
  readonly key: string;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly email: string | null;
  readonly places: ReadonlyArray<ForkAccountPlace>;
  /** The place that read the limits last, or the first one. */
  readonly newest: ForkAccountPlace;
  /** What the turns on all machines showed. */
  readonly mark: ForkAccountMark;
  /** Whether the account as a whole can take a turn. Single models can be used up earlier. */
  readonly room: AccountRoom;
  /** The connected machines that do not have the account. */
  readonly missingOn: ReadonlyArray<ForkMachine>;
}

export interface ForkAccountGroup {
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly list: ForkAccountList;
  /** In the order in which threads use them. */
  readonly rows: ReadonlyArray<ForkAccountRow>;
}

/** The limit of the whole account that is used up the most. */
export function tightestLimit({ newest }: Pick<ForkAccountRow, "newest">) {
  const [tightest] = (newest.provider?.usageLimits?.windows ?? [])
    .filter((window) => window.modelIds === undefined && windowLimitsModel(window, null))
    .sort((a, b) => b.usedPercent - a.usedPercent);
  return tightest === undefined
    ? null
    : { percentLeft: remainingPercent(tightest), label: tightest.label };
}

const emailOf = ({ provider }: ForkAccountPlace) => provider?.auth.email?.toLowerCase();
const readAt = ({ provider }: ForkAccountPlace) =>
  provider?.usageLimits?.windows.length ? Date.parse(provider.usageLimits.checkedAt) : 0;

const placesOn = (machine: ForkMachine): ReadonlyArray<ForkAccountPlace> => {
  const { config, providers } = machine;
  if (config === null || machine.settings === null) return [];
  return deriveProviderInstanceRows(config.settings, providers).flatMap((instance) => {
    const provider = providers.find(({ instanceId }) => instanceId === instance.instanceId);
    const { enabled } = resolveProviderInstanceEnablement(config.settings, instance, null, false);
    // T3 Code lists every provider that it knows. One that nobody set up is no account.
    const isSetUp = instance.explicitInstance !== undefined || provider?.installed === true;
    return isSetUp ? [{ machine, instance, provider, enabled }] : [];
  });
};

/** T3 Code always has an account for the sign-in of the machine, which setup tokens do not need. */
const isUnusedDefault = ({ places }: ForkAccountRow) =>
  places.every(
    ({ instance, provider, enabled }) =>
      instance.isDefault && (!enabled || provider?.auth.status === "unauthenticated"),
  );

/** One id can be a different sign-in on each machine, such as the built-in Codex account. */
function sameAccount(places: ReadonlyArray<ForkAccountPlace>) {
  const accounts: Array<{ readonly email: string | undefined; places: ForkAccountPlace[] }> = [];
  const known = places.filter((place) => emailOf(place) !== undefined);
  for (const place of [...known, ...places.filter((place) => !known.includes(place))]) {
    const email = emailOf(place);
    const account = accounts.find((other) => email === undefined || other.email === email);
    if (account === undefined) accounts.push({ email, places: [place] });
    else account.places.push(place);
  }
  return accounts;
}

export function accountGroups(input: {
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly settings: ForkSettings;
  readonly now: number;
}): ReadonlyArray<ForkAccountGroup> {
  const { machines, settings, now } = input;
  const connected = machines.filter((machine) => machine.settings !== null);
  const places = connected.flatMap(placesOn);
  const rows = [
    ...Map.groupBy(places, ({ instance }) => `${instance.driver}:${instance.instanceId}`),
  ].flatMap(([key, members]) =>
    sameAccount(members).map(({ email, places: own }): ForkAccountRow => {
      const newest = own.reduce((best, place) => (readAt(place) > readAt(best) ? place : best));
      const { driver, instanceId } = newest.instance;
      const mark = own.reduce(
        (all: ForkAccountMark, { machine }) => newestMark(all, machine.marks[instanceId] ?? {}),
        {},
      );
      return {
        key: email === undefined ? key : `${key}:${email}`,
        driver,
        instanceId,
        name: resolveProviderInstanceDisplayName({
          instanceId,
          driver,
          displayName: newest.instance.explicitInstance?.displayName,
        }),
        email: newest.provider?.auth.email ?? null,
        places: own,
        newest,
        mark,
        room:
          newest.provider === undefined
            ? { kind: "unavailable" }
            : accountRoom(newest.provider, null, mark, now),
        missingOn: connected.filter((machine) => !own.some((place) => place.machine === machine)),
      };
    }),
  );
  const order = (driver: ProviderDriverKind) => {
    const index = providerClients.definitions.findIndex(({ driverKind }) => driverKind === driver);
    return index === -1 ? providerClients.definitions.length : index;
  };
  return [...Map.groupBy(rows, ({ driver }) => driver)]
    .sort(([a], [b]) => order(a) - order(b))
    .map(([driver, all]) => {
      const inUse = all.filter((row) => !isUnusedDefault(row));
      const members = inUse.length === 0 ? all : inUse;
      const list = settings.accounts[driver] ?? DEFAULT_ACCOUNT_LIST;
      const checked = members.flatMap(({ newest }) => newest.provider ?? []);
      const sorted = inOrder(checked, list, now);
      const place = ({ newest }: ForkAccountRow) => {
        const index = newest.provider === undefined ? -1 : sorted.indexOf(newest.provider);
        return index === -1 ? sorted.length : index;
      };
      return {
        driver,
        name: PROVIDER_DISPLAY_NAMES[driver] ?? providerClients.get(driver)?.label ?? driver,
        list,
        rows: [...members].sort((a, b) => place(a) - place(b)),
      };
    });
}
