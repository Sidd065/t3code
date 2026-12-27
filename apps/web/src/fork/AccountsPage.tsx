import { accountGroups, type ForkAccountGroup } from "@t3tools/client-runtime/fork/accounts";
import {
  ACCOUNT_ORDERS,
  isAccountOn,
  machineNames,
  movedInOrder,
} from "@t3tools/client-runtime/fork/accountViews";
import { CLAUDE_DRIVER } from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { ownSettings } from "@t3tools/client-runtime/fork/settings";
import { type StandIns, standInsFor } from "@t3tools/client-runtime/fork/standIns";
import type { ForkAccountListPatch, ForkAccountOrder } from "@t3tools/contracts/fork/accounts";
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
import { useChangeForkSettings, useForkMachines } from "./state";
import { WhenAllUsedUpSelect } from "./WhenAllUsedUpSelect";

const isOrder = (value: unknown): value is ForkAccountOrder =>
  typeof value === "string" && value in ACCOUNT_ORDERS;

/** What a list does once every account is used up. */
function WhenAllUsedUp({
  group,
  standIns,
  onChange,
}: {
  readonly group: ForkAccountGroup;
  readonly standIns: StandIns | null;
  readonly onChange: (patch: ForkAccountListPatch) => void;
}) {
  const { whenAllUsedUp } = group.list;
  const [isChoosing, setIsChoosing] = useState(false);
  const title = group.rows.length > 1 ? "When all are used up" : "When it is used up";
  return (
    <div
      data-slot="settings-row"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3 sm:px-4"
    >
      <div className="min-w-0">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">
          {isChoosing || whenAllUsedUp.type === "goOn"
            ? "Threads continue with this model and stay there."
            : "Threads wait for the first reset. You can move them at any time."}
        </p>
      </div>
      <WhenAllUsedUpSelect
        label={title}
        standIns={standIns}
        value={whenAllUsedUp}
        isChoosing={isChoosing}
        onChoosing={setIsChoosing}
        onChange={(next) => (next === null ? undefined : onChange({ whenAllUsedUp: next }))}
      />
    </div>
  );
}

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
  const usable = group.rows.filter(isAccountOn);
  const first = usable.find(({ room }) => room.kind === "ready");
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
                {(order: unknown) =>
                  `First: ${isOrder(order) ? ACCOUNT_ORDERS[order].toLowerCase() : ""}`
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="weekEndsFirst">{ACCOUNT_ORDERS.weekEndsFirst}</SelectItem>
              <SelectItem value="fixed">{ACCOUNT_ORDERS.fixed}</SelectItem>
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
          onMove={(by) =>
            change({ order: "fixed", instanceIds: movedInOrder(group.rows, row, index + by) })
          }
          canMoveUp={index > 0}
          canMoveDown={index < group.rows.length - 1}
        />
      ))}
      <WhenAllUsedUp
        group={group}
        standIns={standInsFor(group.driver, groups, machines)}
        onChange={change}
      />
    </SettingsSection>
  );
}

/** Machines that got their own settings before they were connected to the others. */
function MachinesApart({ apart }: { readonly apart: ReadonlyArray<ForkMachine> }) {
  const changeSettings = useChangeForkSettings();
  if (apart.length === 0) return null;
  const names = machineNames(apart);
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
        <AccountGroup key={group.driver} group={group} groups={groups} machines={known} now={now} />
      ))}
      {offline.length > 0 ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          Not connected: {machineNames(offline)}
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
