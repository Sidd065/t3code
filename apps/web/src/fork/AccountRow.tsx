import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import {
  accountBadge,
  accountNotes,
  accountSubtitle,
  isAccountOn,
  machineNames,
  placeToCheck,
  signedOutPlace,
} from "@t3tools/client-runtime/fork/accountViews";
import { changeAccount, hasClaudeToken } from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { ChevronRightIcon, MoreVertical } from "lucide-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { LimitWindows } from "../components/usage/UsageLimits";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { textDirection } from "../textDirection";
import { AccountThreads } from "./AccountThreads";
import { ClaudeAccountDialog } from "./ClaudeAccountDialog";
import { openMoveThreadsDialog } from "./moveThreadsRequest";
import { RemoveAccountDialog, RenameAccountDialog } from "./AccountDialogs";
import { useWriteToMachines } from "./state";
import { useAccountThreads } from "./useAccountThreads";
import { useUpcomingTime } from "./words";

const BADGE_VARIANTS = {
  good: "success",
  warning: "warning",
  bad: "error",
  quiet: "outline",
} as const;

/** Reads the limits again. Claude names those of a setup token only in the answer to a message. */
function CheckNow({ row }: { readonly row: ForkAccountRow }) {
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const [isChecking, setIsChecking] = useState(false);
  const { machine, needsMessage } = placeToCheck(row);
  const check = async () => {
    setIsChecking(true);
    await writeTo([machine], ({ environmentId }) =>
      refresh({
        environmentId,
        input: { instanceId: row.instanceId, limitsOnly: true, fresh: true },
      }),
    );
    setIsChecking(false);
  };
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={isChecking}
          aria-busy={isChecking}
          aria-label={`Check the limits of ${row.name} now`}
          onClick={() => void check()}
        >
          <RefreshIcon refreshing={isChecking} />
        </Button>
      }
      label={needsMessage ? "Check now with a one-word message" : "Check now"}
    />
  );
}

type AccountDialog = "token" | "rename" | "remove";

export function AccountRow({
  row,
  place,
  isFirst,
  machines,
  now,
  onMove,
  canMoveUp,
  canMoveDown,
}: {
  readonly row: ForkAccountRow;
  /** Its place in the order of use, or null when there is nothing to order. */
  readonly place: number | null;
  /** New threads start on it. */
  readonly isFirst: boolean;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly now: number;
  readonly onMove: (by: -1 | 1) => void;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}) {
  const m = useMessages();
  const [showsThreads, setShowsThreads] = useState(false);
  const [dialog, setDialog] = useState<AccountDialog | null>(null);
  const threads = useAccountThreads(row);
  const time = useUpcomingTime();
  const badge = accountBadge(row, isFirst, time);
  const notes = accountNotes(row, now, time);
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const writeTo = useWriteToMachines();

  const { provider, instance, machine } = row.newest;
  const signedOut = signedOutPlace(row);
  const limits = provider?.usageLimits;
  const windows = limits?.windows ?? [];
  const isOn = isAccountOn(row);
  const hasToken = row.places.some(hasClaudeToken);
  const subtitle = accountSubtitle(row, machines);
  const switchTo = (enabled: boolean) =>
    void writeTo(
      row.places.map((entry) => ({ ...entry.machine, entry })),
      ({ environmentId, entry }) =>
        mutate({
          environmentId,
          input: { patch: {}, providerInstanceMutation: changeAccount(row, entry, { enabled }) },
        }),
    );

  return (
    <div data-slot="settings-row" className="flex flex-col gap-2.5 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex shrink-0 items-center gap-2">
          {place === null ? null : (
            <span className="w-3 text-center text-xs text-muted-foreground tabular-nums">
              {place}
            </span>
          )}
          <ProviderInstanceIcon
            driverKind={row.driver}
            displayName={row.name}
            accentColor={instance.explicitInstance?.accentColor}
            badgeContent="none"
          />
        </span>
        <div className={cn("min-w-0 flex-1 basis-40", !isOn && "opacity-60")}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              dir={textDirection(row.name)}
              className="min-w-0 truncate text-sm font-medium text-foreground"
            >
              {row.name}
            </h3>
            {badge === null ? null : (
              <Badge variant={BADGE_VARIANTS[badge.tone]}>{badge.text}</Badge>
            )}
          </div>
          {subtitle === "" ? null : (
            <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
          )}
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-3">
          {signedOut === null ? null : hasToken ? (
            <Button size="xs" variant="outline" onClick={() => setDialog("token")}>
              New token…
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              render={
                <Link
                  to="/settings/providers"
                  search={{
                    environmentId: signedOut.machine.environmentId,
                    instanceId: row.instanceId,
                  }}
                />
              }
            >
              Sign in…
            </Button>
          )}
          {threads.length === 0 ? null : (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={showsThreads}
              onClick={() => setShowsThreads(!showsThreads)}
            >
              {threads.length === 1 ? "1 thread" : `${threads.length} threads`}
              <ChevronRightIcon
                className={cn("transition-transform", showsThreads && "rotate-90")}
              />
            </Button>
          )}
          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={`More actions for ${row.name}`}
                    />
                  }
                />
              }
              label="More actions"
            >
              <MoreVertical />
            </SharedTooltipTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => openMoveThreadsDialog({ type: "account", row })}>
                Move its threads…
              </MenuItem>
              {canMoveUp ? <MenuItem onClick={() => onMove(-1)}>Use earlier</MenuItem> : null}
              {canMoveDown ? <MenuItem onClick={() => onMove(1)}>Use later</MenuItem> : null}
              <MenuSeparator />
              {hasToken ? (
                <MenuItem onClick={() => setDialog("token")}>
                  {row.missingOn.length === 0
                    ? "New token…"
                    : `Add on ${machineNames(row.missingOn)}…`}
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => setDialog("rename")}>Rename…</MenuItem>
              <MenuItem onClick={() => switchTo(!isOn)}>
                {isOn ? "Switch off" : "Switch on"}
              </MenuItem>
              <MenuItem
                render={
                  <Link
                    to="/settings/providers"
                    search={{ environmentId: machine.environmentId, instanceId: row.instanceId }}
                  />
                }
              >
                All settings
              </MenuItem>
              {instance.isDefault ? null : (
                <MenuItem variant="destructive" onClick={() => setDialog("remove")}>
                  Remove…
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        </div>
      </div>
      {isOn &&
      (windows.length > 0 || limits?.unavailable?.message !== undefined || notes.length > 0) ? (
        <div className={cn("flex flex-col gap-1.5", place === null ? "sm:ps-8" : "sm:ps-13")}>
          {windows.length > 0 ? (
            <div className="min-w-72">
              <LimitWindows
                driver={row.driver}
                accentColor={instance.explicitInstance?.accentColor}
                windows={windows}
                now={now}
                compact
              />
            </div>
          ) : limits?.unavailable?.message === undefined ? null : (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              {limits.unavailable.message}
              <CheckNow row={row} />
            </div>
          )}
          {notes.map((note) => (
            <p key={note} className="text-xs text-warning-foreground">
              {note}
            </p>
          ))}
          {windows.length > 0 && limits !== undefined ? (
            <div className="flex items-center gap-1 text-xs text-muted-foreground/70">
              {`Read ${formatRelativeTimeLabel(limits.checkedAt, m, now)}`}
              {machines.length > 1 ? ` on ${machine.label}` : ""}
              <CheckNow row={row} />
            </div>
          ) : null}
        </div>
      ) : null}
      {showsThreads && threads.length > 0 ? <AccountThreads row={row} threads={threads} /> : null}
      {dialog === "token" ? (
        <ClaudeAccountDialog machines={machines} row={row} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "rename" ? (
        <RenameAccountDialog row={row} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "remove" ? (
        <RemoveAccountDialog row={row} threads={threads} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}
