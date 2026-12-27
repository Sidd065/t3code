import type { ForkAccountGroup, ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { accountGroups } from "@t3tools/client-runtime/fork/accounts";
import { CLAUDE_DRIVER } from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { ownSettings } from "@t3tools/client-runtime/fork/settings";
import type { ForkAccountListPatch } from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_ACCOUNT_LIST } from "@t3tools/shared/fork/accounts";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { SettingsGroup } from "../components/settings/SettingsGroup";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { useNowMinute } from "../hooks/useNowMinute";
import { AccountRow } from "./AccountRow";
import { ClaudeAccountDialog } from "./ClaudeAccountDialog";
import { ModelAndEffort } from "./ModelAndEffort";
import { useChangeForkSettings, useForkMachines } from "./state";

const ORDERS = {
  weekEndsFirst: "Week that ends first",
  fixed: "Fixed order",
} as const;
const isOrder = (value: unknown): value is keyof typeof ORDERS =>
  typeof value === "string" && value in ORDERS;

/** What a list does once every account is used up: wait, or go on with another provider. */
function WhenAllUsedUp({
  group,
  machine,
  others,
  onChange,
}: {
  readonly group: ForkAccountGroup;
  readonly machine: ForkMachine;
  readonly others: ReadonlyArray<ForkAccountGroup>;
  readonly onChange: (patch: ForkAccountListPatch) => void;
}) {
  const { whenAllUsedUp } = group.list;
  const [choosing, setChoosing] = useState(false);
  const goesOn = whenAllUsedUp.type === "goOn" || choosing;
  // One account stands for its provider here, because the thread takes the next one in its list.
  const standIns = others.flatMap(({ driver, rows }) => {
    const row = rows.find(({ places }) => places.some((place) => place.machine === machine));
    return row === undefined ? [] : [{ driver, instanceId: row.instanceId }];
  });
  const standIn = whenAllUsedUp.type === "goOn" ? whenAllUsedUp.standIn : null;
  const instanceId = standIns.find(({ driver }) => driver === standIn?.driver)?.instanceId;
  const value: ModelSelection | null =
    standIn === null || instanceId === undefined
      ? null
      : {
          instanceId,
          model: standIn.model,
          ...(standIn.options === undefined ? {} : { options: standIn.options }),
        };
  const choose = ({ instanceId: chosen, model, options }: ModelSelection) => {
    const driver = standIns.find((entry) => entry.instanceId === chosen)?.driver;
    if (driver === undefined) return;
    onChange({
      whenAllUsedUp: {
        type: "goOn",
        standIn: { driver, model, ...(options === undefined ? {} : { options }) },
      },
    });
  };
  return (
    <div
      data-slot="settings-row"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3 sm:px-4"
    >
      <div className="min-w-0">
        <h3 className="text-sm font-medium text-foreground">
          {group.rows.length > 1 ? "When all are used up" : "When it is used up"}
        </h3>
        <p className="text-xs text-muted-foreground">
          {goesOn
            ? "Threads continue with this model and stay there."
            : "Threads wait for the first reset. You can move them at any time."}
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {goesOn && standIns.length > 0 ? (
          <ModelAndEffort
            environmentId={machine.environmentId}
            instanceIds={standIns.map((entry) => entry.instanceId)}
            value={value}
            label="Model that takes over"
            emptyLabel="Choose a model"
            onChange={choose}
          />
        ) : null}
        <Select
          value={goesOn ? "goOn" : "waitForReset"}
          onValueChange={(next) => {
            setChoosing(next === "goOn");
            if (next === "waitForReset" && whenAllUsedUp.type === "goOn") {
              onChange({ whenAllUsedUp: { type: "waitForReset" } });
            }
          }}
        >
          <SelectTrigger size="sm" aria-label="When all are used up">
            <SelectValue>
              {(next: string | null) => (next === "goOn" ? "Continue with" : "Wait for the reset")}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="waitForReset">Wait for the reset</SelectItem>
            <SelectItem value="goOn" disabled={standIns.length === 0}>
              Continue with another model
            </SelectItem>
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}

const moved = (
  rows: ReadonlyArray<ForkAccountRow>,
  row: ForkAccountRow,
  by: -1 | 1,
): ReadonlyArray<ProviderInstanceId> => {
  const ids = [...new Set(rows.map(({ instanceId }) => instanceId))];
  const from = ids.indexOf(row.instanceId);
  const to = from + by;
  if (from === -1 || to < 0 || to >= ids.length) return ids;
  [ids[from], ids[to]] = [ids[to]!, ids[from]!];
  return ids;
};

function AccountGroup({
  group,
  groups,
  machines,
  now,
}: {
  readonly group: ForkAccountGroup;
  readonly groups: ReadonlyArray<ForkAccountGroup>;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly now: number;
}) {
  const changeSettings = useChangeForkSettings();
  const change = (patch: ForkAccountListPatch) =>
    void changeSettings({ accounts: { [group.driver]: patch } });
  const usable = group.rows.filter(({ places }) => places.some(({ enabled }) => enabled));
  const first = usable.find(({ room }) => room.kind === "ready");
  const machine = group.rows[0]?.places[0]?.machine;
  return (
    <SettingsSection
      title={group.name}
      headerAction={
        usable.length > 1 ? (
          <Select
            value={group.list.order}
            onValueChange={(order) => {
              if (!isOrder(order)) return;
              // The order on screen is where the owner's own one starts.
              change({ order, instanceIds: group.rows.map(({ instanceId }) => instanceId) });
            }}
          >
            <SelectTrigger
              size="xs"
              variant="ghost"
              aria-label={`Order of the ${group.name} accounts`}
            >
              <SelectValue>
                {(order: unknown) => `First: ${isOrder(order) ? ORDERS[order].toLowerCase() : ""}`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="weekEndsFirst">{ORDERS.weekEndsFirst}</SelectItem>
              <SelectItem value="fixed">{ORDERS.fixed}</SelectItem>
            </SelectPopup>
          </Select>
        ) : null
      }
    >
      {group.rows.map((row, index) => (
        <AccountRow
          key={row.key}
          row={row}
          place={usable.length > 1 && usable.includes(row) ? usable.indexOf(row) + 1 : null}
          isFirst={usable.length > 1 && row === first}
          machines={machines}
          now={now}
          onMove={(by) => change({ order: "fixed", instanceIds: moved(group.rows, row, by) })}
          canMoveUp={index > 0}
          canMoveDown={index < group.rows.length - 1}
        />
      ))}
      {machine === undefined ? null : (
        <WhenAllUsedUp
          group={group}
          machine={machine}
          others={groups.filter((other) => other !== group)}
          onChange={change}
        />
      )}
    </SettingsSection>
  );
}

/** Machines that got their own settings before they were connected to the others. */
function MachinesApart({ apart }: { readonly apart: ReadonlyArray<ForkMachine> }) {
  const changeSettings = useChangeForkSettings();
  if (apart.length === 0) return null;
  const names = apart.map(({ label }) => label).join(", ");
  return (
    <SettingsGroup>
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-4">
        <p className="min-w-0 text-sm text-foreground">
          {apart.length === 1
            ? `${names} has settings of its own`
            : `${names} have settings of their own`}
        </p>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void changeSettings(
              {},
              apart.map(({ environmentId }) => environmentId),
            )
          }
        >
          Use these there too
        </Button>
      </div>
    </SettingsGroup>
  );
}

export function AccountsPage() {
  const machines = useForkMachines();
  const now = Date.parse(useNowMinute());
  const [adding, setAdding] = useState(false);
  const own = ownSettings(machines);
  if (own === null) {
    const isConnecting = machines.some(({ online, config }) => online && config === null);
    return (
      <SettingsPageContainer>
        {isConnecting || machines.length === 0 ? (
          <SettingsLoadingNotice />
        ) : (
          <p className="px-4 text-sm text-muted-foreground">
            Accounts show up as soon as one of your machines is connected.
          </p>
        )}
      </SettingsPageContainer>
    );
  }
  const groups = accountGroups({ machines, settings: own.settings, now });
  const offline = machines.filter(({ online }) => !online);
  const known = machines.filter(({ settings }) => settings !== null);
  return (
    <SettingsPageContainer>
      <div className="flex flex-wrap items-start justify-between gap-3 px-3 sm:px-4">
        <p className="max-w-xl min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
          A thread stays on its account until that is used up. Then it continues with the next one,
          in the same conversation. How long it waits for you before is set under{" "}
          <Link to="/settings/threads" className="text-foreground underline underline-offset-2">
            Threads
          </Link>
          .
        </p>
        <Button size="sm" onClick={() => setAdding(true)}>
          <PlusIcon />
          Add Claude account
        </Button>
      </div>
      <MachinesApart
        apart={machines.filter(({ environmentId }) => own.apart.includes(environmentId))}
      />
      {groups.map((group) => (
        <AccountGroup
          key={group.driver}
          group={{ ...group, list: own.settings.accounts[group.driver] ?? DEFAULT_ACCOUNT_LIST }}
          groups={groups}
          machines={known}
          now={now}
        />
      ))}
      {offline.length > 0 ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          Not connected: {offline.map(({ label }) => label).join(", ")}
        </p>
      ) : null}
      {adding ? (
        <ClaudeAccountDialog
          machines={known}
          names={groups
            .filter(({ driver }) => driver === CLAUDE_DRIVER)
            .flatMap(({ rows }) => rows.map(({ name }) => name))}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}
