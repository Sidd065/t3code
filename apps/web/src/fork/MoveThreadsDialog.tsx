import { useAtomValue } from "@effect/atom-react";
import {
  accountGroups,
  type ForkAccountGroup,
  type ForkAccountRow,
  tightestLimit,
} from "@t3tools/client-runtime/fork/accounts";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { ownSettings } from "@t3tools/client-runtime/fork/settings";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import type { ForkThreadsMoveInput, ForkWhenAllUsedUp } from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { offersModel } from "@t3tools/shared/fork/accounts";
import { useState } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { DialogWindow } from "../components/DialogWindow";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { useNowMinute } from "../hooks/useNowMinute";
import { useAtomCommand } from "../state/use-atom-command";
import { ModelAndEffort } from "./ModelAndEffort";
import {
  closeMoveThreadsDialog,
  type MoveThreadsRequest,
  useMoveThreadsRequest,
} from "./moveThreadsRequest";
import { forkMachines, useForkMachines, useWriteToMachines } from "./state";
import { useAccountThreads } from "./useAccountThreads";
import { useUpcomingTime } from "./words";

function roomText(row: ForkAccountRow, time: (iso: string) => string): string {
  switch (row.room.kind) {
    case "usedUp":
      return row.room.until === null
        ? "used up"
        : `used up until ${time(new Date(row.room.until).toISOString())}`;
    case "signedOut":
      return "signed out";
    case "unavailable":
      return "not ready";
    case "ready": {
      const limit = tightestLimit(row);
      return limit === null ? "" : `${limit.percentLeft}% left (${limit.label})`;
    }
  }
}

/** The account's rows on the machines where the threads are. */
const reachable = (groups: ReadonlyArray<ForkAccountGroup>, machines: ReadonlySet<string>) =>
  groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter(({ places }) =>
        places.some(({ enabled, machine }) => enabled && machines.has(machine.environmentId)),
      ),
    }))
    .filter(({ rows }) => rows.length > 0);

type Rule = "asSet" | "waitForReset" | "goOn";

function MoveThreadsForm({
  threads,
  from,
  groups,
  machines,
  onClose,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** All threads of this account, with the older ones that are not in `threads`. */
  readonly from: ForkAccountRow | null;
  readonly groups: ReadonlyArray<ForkAccountGroup>;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly onClose: () => void;
}) {
  const time = useUpcomingTime();
  const move = useAtomCommand(forkMachines.moveThreads, { reportFailure: false });
  const update = useAtomCommand(forkMachines.updateThreads, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const only = from === null && threads.length === 1 ? threads[0]! : null;
  const rules = useAtomValue(
    forkMachines.rulesAtom((only ?? threads[0])?.environmentId ?? machines[0]!.environmentId),
  );
  const rule = only === null ? undefined : rules[only.id];
  const isPinned = rule?.pinned === true;

  const rows = groups.flatMap((group) => group.rows);
  const [accountKey, setAccountKey] = useState(
    () =>
      rows.find(({ instanceId }) => instanceId === only?.modelSelection.instanceId)?.key ?? null,
  );
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [pinned, setPinned] = useState(isPinned);
  const [whenUsedUp, setWhenUsedUp] = useState<ForkWhenAllUsedUp | null>(
    rule?.whenAllUsedUp ?? null,
  );
  const [isChoosing, setIsChoosing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const account = rows.find(({ key }) => key === accountKey);
  const place = account?.places.find(({ machine }) =>
    machines.some(({ environmentId }) => environmentId === machine.environmentId),
  );
  const provider = place?.provider;
  const needsModel =
    provider !== undefined &&
    threads.some(({ modelSelection }) => !offersModel(provider, modelSelection.model));
  const working = threads.filter(({ runtime }) => threadRuntimeIsActive(runtime)).length;
  const isElsewhere = (thread: EnvironmentThreadShell) =>
    account !== undefined && thread.modelSelection.instanceId !== account.instanceId;
  const running = threads
    .filter(isElsewhere)
    .flatMap(({ pendingBackgroundTasks }) =>
      pendingBackgroundTasks.map(({ description, taskId }) => description ?? taskId),
    );
  const isChange =
    account !== undefined && (model !== null || from !== null || threads.some(isElsewhere));

  const standInRows = groups
    .filter(({ driver }) => driver !== account?.driver)
    .flatMap((group) => group.rows.slice(0, 1));
  const ruleKind: Rule = isChoosing ? "goOn" : (whenUsedUp?.type ?? "asSet");
  const standIn = whenUsedUp?.type === "goOn" ? whenUsedUp.standIn : null;
  const standInRow = standInRows.find(({ driver }) => driver === standIn?.driver);

  const save = async () => {
    setIsSaving(true);
    const idsOn = (environmentId: string) =>
      threads.filter((thread) => thread.environmentId === environmentId).map(({ id }) => id);
    const hasRule =
      pinned !== isPinned ||
      JSON.stringify(whenUsedUp) !== JSON.stringify(rule?.whenAllUsedUp ?? null);
    let isSaved =
      !hasRule ||
      (await writeTo(
        machines.filter(({ environmentId }) => idsOn(environmentId).length > 0),
        ({ environmentId }) =>
          update({
            environmentId,
            input: { threadIds: idsOn(environmentId), pinned, whenAllUsedUp: whenUsedUp },
          }),
      ));
    let without = 0;
    if (isSaved && isChange && account !== undefined) {
      const to: NonNullable<ForkThreadsMoveInput["to"]> = {
        instanceId: account.instanceId,
        ...(model === null ? {} : { model: model.model }),
        ...(model?.options === undefined ? {} : { options: model.options }),
      };
      isSaved = await writeTo(
        machines.filter(({ environmentId }) =>
          account.places.some(({ machine }) => machine.environmentId === environmentId),
        ),
        async ({ environmentId }) => {
          const result = await move({
            environmentId,
            input: {
              threadIds: idsOn(environmentId),
              ...(from === null ? {} : { from: from.instanceId }),
              to,
            },
          });
          if (result._tag === "Success") without += result.value.withoutModel.length;
          return result;
        },
      );
    }
    setIsSaving(false);
    if (!isSaved) return;
    if (without > 0) {
      toastManager.add({
        type: "warning",
        title: `${without === 1 ? "1 thread stays" : `${without} threads stay`} where ${without === 1 ? "it is" : "they are"}`,
        description: `${account?.name ?? "The account"} does not have their model. Move them with another model.`,
      });
    }
    onClose();
  };

  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <RadioGroup value={accountKey} onValueChange={(key) => setAccountKey(String(key))}>
            {groups.map((group) => (
              <div key={group.driver} className="flex flex-col gap-2">
                {groups.length > 1 ? (
                  <p className="text-xs font-medium text-muted-foreground">{group.name}</p>
                ) : null}
                {group.rows
                  .filter(({ key }) => key !== from?.key)
                  .map((row) => (
                    <label key={row.key} className="flex items-center gap-2 text-sm">
                      <Radio value={row.key} />
                      <ProviderInstanceIcon
                        driverKind={row.driver}
                        displayName={row.name}
                        badgeContent="none"
                      />
                      <span className="min-w-0 truncate">{row.name}</span>
                      <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                        {roomText(row, time)}
                      </span>
                    </label>
                  ))}
              </div>
            ))}
          </RadioGroup>
          {account === undefined || place === undefined ? null : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">Model</span>
              <div className="flex items-center gap-1.5">
                {model === null ? null : (
                  <Button size="xs" variant="ghost-muted" onClick={() => setModel(null)}>
                    Keep
                  </Button>
                )}
                <ModelAndEffort
                  key={account.key}
                  environmentId={place.machine.environmentId}
                  instanceIds={[account.instanceId]}
                  value={model}
                  label="Model"
                  emptyLabel={
                    needsModel ? "Choose a model" : only === null ? "Each keeps its own" : "Keep"
                  }
                  onChange={setModel}
                />
              </div>
            </div>
          )}
          {from !== null ? null : (
            <div className="flex flex-col gap-3 border-t border-border/60 pt-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={pinned}
                  onCheckedChange={(checked) => setPinned(checked === true)}
                />
                Stay on this account, also when it is used up
              </label>
              {pinned ? null : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm">When all accounts are used up</span>
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {ruleKind === "goOn" && standInRows[0] !== undefined ? (
                      <ModelAndEffort
                        environmentId={standInRows[0].places[0]!.machine.environmentId}
                        instanceIds={standInRows.map(({ instanceId }) => instanceId)}
                        value={
                          standIn === null || standInRow === undefined
                            ? null
                            : {
                                instanceId: standInRow.instanceId,
                                model: standIn.model,
                                ...(standIn.options === undefined
                                  ? {}
                                  : { options: standIn.options }),
                              }
                        }
                        label="Model that takes over"
                        emptyLabel="Choose a model"
                        onChange={({ instanceId, model: slug, options }) => {
                          const driver = standInRows.find(
                            (row) => row.instanceId === instanceId,
                          )?.driver;
                          if (driver === undefined) return;
                          setIsChoosing(false);
                          setWhenUsedUp({
                            type: "goOn",
                            standIn: {
                              driver,
                              model: slug,
                              ...(options === undefined ? {} : { options }),
                            },
                          });
                        }}
                      />
                    ) : null}
                    <Select
                      value={ruleKind}
                      onValueChange={(next) => {
                        setIsChoosing(next === "goOn" && standIn === null);
                        if (next === "asSet") setWhenUsedUp(null);
                        if (next === "waitForReset") setWhenUsedUp({ type: "waitForReset" });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label="When all accounts are used up">
                        <SelectValue>
                          {(kind: Rule | null) =>
                            kind === "goOn"
                              ? "Continue with"
                              : kind === "waitForReset"
                                ? "Wait for the reset"
                                : "As set for all threads"
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        <SelectItem value="asSet">As set for all threads</SelectItem>
                        <SelectItem value="waitForReset">Wait for the reset</SelectItem>
                        <SelectItem value="goOn" disabled={standInRows.length === 0}>
                          Continue with another model
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
              )}
            </div>
          )}
          {isChange && (working > 0 || running.length > 0) ? (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              {working > 0 ? (
                <p>
                  {only !== null
                    ? "It is working and moves as soon as its turn ends."
                    : `${working} of them ${working === 1 ? "is working and moves as soon as its turn ends" : "are working and move as soon as their turns end"}.`}
                </p>
              ) : null}
              {running.length > 0 ? (
                <p>
                  {`Still running in the background: ${running.slice(0, 3).join(", ")}${running.length > 3 ? ` and ${running.length - 3} more` : ""}. The move ends it once your waiting time is over.`}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={
            isSaving || isChoosing || (isChange ? needsModel && model === null : only === null)
          }
          aria-busy={isSaving}
          onClick={() => void save()}
        >
          {isSaving ? <Spinner /> : null}
          {isChange ? "Move" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}

function MoveThreadsDialog({ request }: { readonly request: MoveThreadsRequest }) {
  const all = useForkMachines();
  const now = Date.parse(useNowMinute());
  const from = request.type === "account" ? request.row : null;
  const accountThreads = useAccountThreads(from ?? NO_ACCOUNT);
  const threads = request.type === "account" ? accountThreads : request.threads;
  const ids = new Set(
    from === null
      ? threads.map(({ environmentId }) => environmentId)
      : from.places.map(({ machine }) => machine.environmentId),
  );
  const machines = all.filter(
    ({ environmentId, settings }) => settings !== null && ids.has(environmentId),
  );
  const own = ownSettings(machines);
  const groups =
    own === null ? [] : reachable(accountGroups({ machines, settings: own.settings, now }), ids);
  const [first] = threads;
  const title =
    from !== null
      ? `Move all threads of ${from.name}`
      : threads.length === 1
        ? "Account of this thread"
        : `Move ${threads.length} threads`;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeMoveThreadsDialog())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {from === null && threads.length === 1
              ? (first?.title ?? "")
              : "The conversations go along. A running turn is never cut off."}
          </DialogDescription>
        </DialogHeader>
        {machines.length === 0 ? (
          <DialogPanel>
            <p className="text-sm text-muted-foreground">
              The machine of {threads.length === 1 ? "this thread" : "these threads"} is not
              connected.
            </p>
          </DialogPanel>
        ) : (
          <MoveThreadsForm
            threads={threads}
            from={from}
            groups={groups}
            machines={machines}
            onClose={closeMoveThreadsDialog}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

const NO_ACCOUNT = { instanceId: "" as ForkAccountRow["instanceId"], places: [] };

export function MoveThreadsDialogHost() {
  const request = useMoveThreadsRequest((state) => state.request);
  if (request === null) return null;
  return (
    <DialogWindow key={request.key} onWindowClosed={closeMoveThreadsDialog}>
      <MoveThreadsDialog request={request} />
    </DialogWindow>
  );
}
