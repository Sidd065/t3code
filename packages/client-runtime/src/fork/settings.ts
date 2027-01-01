/**
 * The owner sets the waits and the accounts once for all machines. No machine knows the others, so
 * the clients pass the settings on: each change goes to all machines that are connected, and one
 * that was away gets the newest settings of its group once it is back.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkSettings,
  ForkSettingsPatch,
  ForkSettingsShared,
  ForkWaitMinutes,
} from "@t3tools/contracts/fork/settings";
import { patchedSettings } from "@t3tools/shared/fork/settings";

import type { ForkMachine } from "./machines.ts";

type SettingsMachine = Pick<ForkMachine, "environmentId" | "canWriteSettings" | "settings">;
type KnownMachine = SettingsMachine & { readonly settings: ForkSettings };

export interface SettingsCopy {
  readonly environmentId: EnvironmentId;
  readonly input: ForkSettingsPatch;
}

const isKnown = (machine: SettingsMachine): machine is KnownMachine => machine.settings !== null;
const changedAt = ({ settings: { shared } }: KnownMachine) =>
  shared === undefined ? 0 : Date.parse(shared.at);

interface SettingsGroup {
  /** Undefined: nobody changed a setting on these machines yet. */
  readonly id: string | undefined;
  readonly machines: ReadonlyArray<KnownMachine>;
  readonly newest: KnownMachine;
}

/** The machines by group, the group of the most machines first. */
function groupsOf(machines: ReadonlyArray<SettingsMachine>): ReadonlyArray<SettingsGroup> {
  const byId = Map.groupBy(machines.filter(isKnown), ({ settings }) => settings.shared?.group);
  return [...byId]
    .map(([id, members]) => ({
      id,
      machines: members,
      newest: members.reduce((newest, machine) =>
        changedAt(machine) > changedAt(newest) ? machine : newest,
      ),
    }))
    .sort(
      (a, b) =>
        Number(a.id === undefined) - Number(b.id === undefined) ||
        b.machines.length - a.machines.length ||
        changedAt(b.newest) - changedAt(a.newest),
    );
}

const copyTo =
  (settings: ForkSettings, shared: ForkSettingsShared) =>
  ({ environmentId }: SettingsMachine): SettingsCopy => ({
    environmentId,
    input: { replace: true, shared, waits: settings.waits, accounts: settings.accounts },
  });

export interface OwnSettings {
  readonly settings: ForkSettings;
  /** Machines with settings of their own, which a change leaves alone. */
  readonly apart: ReadonlyArray<EnvironmentId>;
  /** The connected machines that a change reaches. */
  readonly reached: ReadonlyArray<EnvironmentId>;
}

const ownGroups = (groups: ReadonlyArray<SettingsGroup>) => {
  const [first, ...others] = groups;
  return {
    first,
    joined: groups.filter((group) => group === first || group.id === undefined),
    apart: others.filter(({ id }) => id !== undefined),
  };
};

const idsOf = (groups: ReadonlyArray<SettingsGroup>) =>
  groups.flatMap((group) => group.machines.map(({ environmentId }) => environmentId));

/** The settings that the clients show and change, or null while no machine is read. */
export function ownSettings(machines: ReadonlyArray<SettingsMachine>): OwnSettings | null {
  const { first, joined, apart } = ownGroups(groupsOf(machines));
  if (first === undefined) return null;
  return { settings: first.newest.settings, apart: idsOf(apart), reached: idsOf(joined) };
}

/** Old timers always rejected. Only offer approval when the connected servers understand it. */
export function supportsPermissionAction(own: OwnSettings, machines: ReadonlyArray<ForkMachine>) {
  return machines.every(
    (machine) =>
      !own.reached.includes(machine.environmentId) ||
      (machine.config?.environment.capabilities.fork ?? 0) >= 8,
  );
}

export function permissionTimer(waits: ForkSettings["waits"], supported: boolean) {
  const action =
    waits.permissionAction ?? (waits.permissionRequest === null ? "approve" : "reject");
  return {
    supported,
    action,
    description: !supported
      ? waits.permissionAction === "approve" && waits.permissionRequest !== null
        ? "Updated servers approve and older servers reject. Changing the timer here selects Reject for all."
        : "Older servers reject timed requests. Update them to choose the action."
      : waits.permissionRequest === null
        ? "No automatic response while set to Never."
        : action === "approve"
          ? "Approves each unanswered request once."
          : "Rejects each unanswered request.",
    // Send the action and delay together, including the first time Never changes to a timer.
    minutesPatch: (permissionRequest: ForkWaitMinutes) =>
      supported
        ? { permissionRequest, permissionAction: action }
        : waits.permissionAction === "approve" && permissionRequest !== null
          ? { permissionRequest, permissionAction: "reject" as const }
          : { permissionRequest },
  };
}

/** What to write to which machine, so that a change reaches all that share the settings. */
export function changeSettings<Machine extends SettingsMachine>(input: {
  readonly machines: ReadonlyArray<Machine>;
  readonly change: Pick<ForkSettingsPatch, "waits" | "accounts">;
  readonly now: string;
  /** Names the group when nobody changed a setting before. */
  readonly newGroup: string;
  /** Machines with settings of their own that take these from now on. */
  readonly join?: ReadonlyArray<EnvironmentId> | undefined;
}): ReadonlyArray<Machine & { readonly copy: SettingsCopy }> {
  const { first, joined, apart } = ownGroups(groupsOf(input.machines));
  if (first === undefined) return [];
  const shared = { group: first.id ?? input.newGroup, at: input.now };
  const copy = copyTo(patchedSettings(first.newest.settings, input.change), shared);
  const reached = new Set([
    ...idsOf(joined),
    ...idsOf(apart).filter((environmentId) => input.join?.includes(environmentId) === true),
  ]);
  return input.machines
    .filter((machine) => machine.canWriteSettings && reached.has(machine.environmentId))
    .map((machine) => ({ ...machine, copy: copy(machine) }));
}

/** What brings the machines of each group back in step, such as a laptop that was switched off. */
export function settingsToCopy(
  machines: ReadonlyArray<SettingsMachine>,
): ReadonlyArray<SettingsCopy> {
  const groups = groupsOf(machines);
  const named = groups.filter(({ id }) => id !== undefined);
  return named.flatMap(({ machines: members, newest }) => {
    const { shared } = newest.settings;
    if (shared === undefined) return [];
    const unchanged = groups.find(({ id }) => id === undefined)?.machines ?? [];
    return [
      ...members.filter((machine) => changedAt(machine) < changedAt(newest)),
      // Which of several groups a new machine belongs to is for the owner to say.
      ...(named.length === 1 ? unchanged : []),
    ]
      .filter(({ canWriteSettings }) => canWriteSettings)
      .map(copyTo(newest.settings, shared));
  });
}
