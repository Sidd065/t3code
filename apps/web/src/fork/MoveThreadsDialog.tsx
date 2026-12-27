import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { accountRoomText } from "@t3tools/client-runtime/fork/accountViews";
import {
  type MoveThreadsChoice,
  type MoveThreadsOffer,
  moveThreadsOffer,
  moveThreadsPlan,
  type MoveThreadsRequest,
  moveThreadsStart,
  moveThreadsTitle,
  onlyThread,
  saveMoveThreads,
} from "@t3tools/client-runtime/fork/moveThreads";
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
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { useNowMinute } from "../hooks/useNowMinute";
import { environmentThreadShells } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { ModelAndEffort } from "./ModelAndEffort";
import { closeMoveThreadsDialog, useMoveThreadsRequest } from "./moveThreadsRequest";
import { forkMachines, useForkMachines, useWriteToMachines } from "./state";
import { WhenAllUsedUpSelect } from "./WhenAllUsedUpSelect";
import { useUpcomingTime } from "./words";

function MoveThreadsForm({
  offer,
  onClose,
}: {
  readonly offer: MoveThreadsOffer;
  readonly onClose: () => void;
}) {
  const { from, groups } = offer;
  const time = useUpcomingTime();
  const move = useAtomCommand(forkMachines.moveThreads, { reportFailure: false });
  const update = useAtomCommand(forkMachines.updateThreads, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const only = onlyThread(offer);
  const rule = useAtomValue(
    forkMachines.threadRuleAtom(only && scopeThreadRef(only.environmentId, only.id)),
  );
  const [changes, setChanges] = useState<Partial<MoveThreadsChoice>>({});
  const change = (next: Partial<MoveThreadsChoice>) => setChanges((all) => ({ ...all, ...next }));
  const choice = { ...moveThreadsStart(offer, rule), ...changes };
  const [isChoosing, setIsChoosing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const { account, place, needsModel, isMove, hints, canSave, standIns } = moveThreadsPlan(
    offer,
    choice,
  );

  const save = async () => {
    setIsSaving(true);
    const { isSaved, notice } = await saveMoveThreads(offer, choice, rule, {
      update,
      move,
      writeTo,
    });
    setIsSaving(false);
    if (notice !== null) {
      toastManager.add({ type: "warning", title: "Not every thread moves", description: notice });
    }
    if (isSaved) onClose();
  };

  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <RadioGroup
            value={choice.accountKey}
            onValueChange={(key) => change({ accountKey: String(key), model: null })}
          >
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
                        {accountRoomText(row, time)}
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
                {choice.model === null ? null : (
                  <Button size="xs" variant="ghost-muted" onClick={() => change({ model: null })}>
                    Keep
                  </Button>
                )}
                <ModelAndEffort
                  key={account.key}
                  environmentId={place.machine.environmentId}
                  instanceIds={[account.instanceId]}
                  value={choice.model}
                  label="Model"
                  emptyLabel={
                    needsModel ? "Choose a model" : only === null ? "Each keeps its own" : "Keep"
                  }
                  onChange={(model) => change({ model })}
                />
              </div>
            </div>
          )}
          {from !== null ? null : (
            <div className="flex flex-col gap-3 border-t border-border/60 pt-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={choice.pinned}
                  onCheckedChange={(checked) => change({ pinned: checked === true })}
                />
                Stay on this account, also when it is used up
              </label>
              {choice.pinned ? null : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm">When all accounts are used up</span>
                  <WhenAllUsedUpSelect
                    label="When all accounts are used up"
                    standIns={standIns}
                    value={choice.whenAllUsedUp}
                    isChoosing={isChoosing}
                    onChoosing={setIsChoosing}
                    onChange={(whenAllUsedUp) => change({ whenAllUsedUp })}
                    canBeAsSet
                  />
                </div>
              )}
            </div>
          )}
          {hints.length === 0 ? null : (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              {hints.map((hint) => (
                <p key={hint}>{hint}</p>
              ))}
            </div>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={isSaving || isChoosing || !canSave}
          aria-busy={isSaving}
          onClick={() => void save()}
        >
          {isSaving ? <Spinner /> : null}
          {isMove ? "Move" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}

function MoveThreadsDialog({ request }: { readonly request: MoveThreadsRequest }) {
  const machines = useForkMachines();
  const now = Date.parse(useNowMinute());
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const offer = moveThreadsOffer({ request, threads, machines, now });
  const only = onlyThread(offer);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeMoveThreadsDialog())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{moveThreadsTitle(offer)}</DialogTitle>
          <DialogDescription>
            {only?.title ?? "The conversations go along. A running turn is never cut off."}
          </DialogDescription>
        </DialogHeader>
        {offer.machines.length === 0 ? (
          <DialogPanel>
            <p className="text-sm text-muted-foreground">
              The machine of {only === null ? "these threads" : "this thread"} is not connected.
            </p>
          </DialogPanel>
        ) : (
          <MoveThreadsForm offer={offer} onClose={closeMoveThreadsDialog} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

export function MoveThreadsDialogHost() {
  const request = useMoveThreadsRequest((state) => state.request);
  if (request === null) return null;
  return (
    <DialogWindow key={request.key} onWindowClosed={closeMoveThreadsDialog}>
      <MoveThreadsDialog request={request} />
    </DialogWindow>
  );
}
