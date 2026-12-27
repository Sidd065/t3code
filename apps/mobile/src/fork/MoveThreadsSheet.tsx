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
import { goOnWith, standInSelection } from "@t3tools/client-runtime/fork/standIns";
import { useState } from "react";
import { View } from "react-native";

import { ProviderIcon } from "../components/ProviderIcon";
import { AppText as Text } from "../components/ui/AppText";
import * as Dialog from "../components/ui/Dialog";
import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { ListRow } from "../components/ui/ListRow";
import { ListSection } from "../components/ui/ListSection";
import { ListToggleRow } from "../components/ui/ListToggleRow";
import { Sheet } from "../components/ui/Sheet";
import type { SheetPage } from "../components/ui/Sheet.types";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { useNowMinuteMs } from "../lib/clock";
import { environmentThreadShells } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { ModelAndEffort, useModelLabel } from "./ModelAndEffort";
import { forkMachines } from "./machines";
import { useForkMachines, useWriteToMachines } from "./state";
import { useUpcomingTime } from "./words";

function Hint({ children }: { readonly children: string }) {
  return (
    <Text textRole="footnote" className="px-4 text-foreground-muted">
      {children}
    </Text>
  );
}

function Accounts({
  offer: { from, groups },
  accountKey,
  onPick,
}: {
  readonly offer: MoveThreadsOffer;
  readonly accountKey: string | null;
  readonly onPick: (key: string) => void;
}) {
  const time = useUpcomingTime();
  return groups.map((group) => {
    const rows = group.rows.filter(({ key }) => key !== from?.key);
    if (rows.length === 0) return null;
    return (
      <ListSection key={group.driver} title={group.name} separated>
        {rows.map((row) => (
          <ListChoiceRow
            key={row.key}
            label={row.name}
            description={accountRoomText(row, time)}
            leading={<ProviderIcon provider={row.driver} size={22} />}
            selected={row.key === accountKey}
            onPress={() => onPick(row.key)}
          />
        ))}
      </ListSection>
    );
  });
}

export function MoveThreadsSheet({
  request,
  onClose,
}: {
  readonly request: MoveThreadsRequest;
  readonly onClose: () => void;
}) {
  const machines = useForkMachines();
  const now = useNowMinuteMs();
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const offer = moveThreadsOffer({ request, threads, machines, now });
  const only = onlyThread(offer);
  const rule = useAtomValue(
    forkMachines.threadRuleAtom(only && scopeThreadRef(only.environmentId, only.id)),
  );
  const move = useAtomCommand(forkMachines.moveThreads, { reportFailure: false });
  const update = useAtomCommand(forkMachines.updateThreads, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const [isOpen, setIsOpen] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [picking, setPicking] = useState<"model" | "standIn" | null>(null);
  const [changes, setChanges] = useState<Partial<MoveThreadsChoice>>({});
  const change = (next: Partial<MoveThreadsChoice>) => setChanges((all) => ({ ...all, ...next }));

  const choice = { ...moveThreadsStart(offer, rule), ...changes };
  const { account, place, needsModel, isMove, hints, canSave, standIns } = moveThreadsPlan(
    offer,
    choice,
  );
  const model = useModelLabel(place?.machine.environmentId ?? null, choice.model);
  const { whenAllUsedUp } = choice;
  const standIn = standInSelection(standIns, whenAllUsedUp);
  const standInName = useModelLabel(standIns?.environmentId ?? null, standIn);
  const standInLabel =
    whenAllUsedUp?.type === "goOn" ? standInName || whenAllUsedUp.standIn.model : null;

  const save = async () => {
    setIsSaving(true);
    const { isSaved, notice } = await saveMoveThreads(offer, choice, rule, {
      update,
      move,
      writeTo,
    });
    setIsSaving(false);
    if (notice !== null) Dialog.alert("Not every thread moves", notice);
    if (isSaved) setIsOpen(false);
  };

  const back = () => setPicking(null);
  const pages: SheetPage[] = [];
  if (picking === "model" && account !== undefined && place !== undefined) {
    pages.push({
      key: picking,
      title: "Model",
      onBack: back,
      children: (
        <ModelAndEffort
          environmentId={place.machine.environmentId}
          instanceIds={[account.instanceId]}
          value={choice.model}
          onChange={(next) => change({ model: next })}
        />
      ),
    });
  }
  if (picking === "standIn" && standIns !== null) {
    pages.push({
      key: picking,
      title: "Model that takes over",
      onBack: back,
      children: (
        <ModelAndEffort
          environmentId={standIns.environmentId}
          instanceIds={standIns.accounts.map(({ instanceId }) => instanceId)}
          value={standIn}
          onChange={(next) => change({ whenAllUsedUp: goOnWith(standIns, next) })}
        />
      ),
    });
  }
  return (
    <Sheet
      title={moveThreadsTitle(offer)}
      open={isOpen}
      onClose={onClose}
      fullHeight
      dismissDisabled={isSaving}
      confirm={{
        label: isMove ? "Move" : "Save",
        disabled: !canSave,
        loading: isSaving,
        onPress: () => void save(),
      }}
      pages={pages}
    >
      <SheetFormScrollView>
        {offer.machines.length === 0 ? (
          <Hint>
            {only === null
              ? "The machine of these threads is not connected."
              : "The machine of this thread is not connected."}
          </Hint>
        ) : (
          <>
            <Hint>
              {only?.title ?? "The conversations go along. A running turn is never cut off."}
            </Hint>
            <Accounts
              offer={offer}
              accountKey={choice.accountKey}
              onPick={(accountKey) => change({ accountKey, model: null })}
            />
            {account === undefined ? null : (
              <ListSection title="Model" separated>
                <ListChoiceRow
                  label={only === null ? "Each thread keeps its own" : "Keep"}
                  {...(needsModel
                    ? {
                        description: `${account.name} does not have ${only === null ? "all of them" : "it"}`,
                      }
                    : {})}
                  selected={choice.model === null}
                  disabled={needsModel}
                  onPress={() => change({ model: null })}
                />
                <ListRow
                  label={choice.model === null ? "Another model" : model}
                  selected={choice.model !== null}
                  onPress={() => setPicking("model")}
                />
              </ListSection>
            )}
            {hints.length === 0 ? null : (
              <View className="gap-2">
                {hints.map((hint) => (
                  <Hint key={hint}>{hint}</Hint>
                ))}
              </View>
            )}
            {offer.from !== null ? null : (
              <ListSection>
                <ListToggleRow
                  label="Stay on this account"
                  description="Also when it is used up"
                  value={choice.pinned}
                  onValueChange={(pinned) => change({ pinned })}
                />
              </ListSection>
            )}
            {offer.from !== null || choice.pinned ? null : (
              <ListSection title="When all accounts are used up" separated>
                <ListChoiceRow
                  label="As set for all threads"
                  selected={whenAllUsedUp === null}
                  onPress={() => change({ whenAllUsedUp: null })}
                />
                <ListChoiceRow
                  label="Wait for the reset"
                  selected={whenAllUsedUp?.type === "waitForReset"}
                  onPress={() => change({ whenAllUsedUp: { type: "waitForReset" } })}
                />
                {standIns === null ? null : (
                  <ListRow
                    label="Continue with another model"
                    {...(standInLabel === null ? {} : { description: standInLabel })}
                    selected={whenAllUsedUp?.type === "goOn"}
                    onPress={() => setPicking("standIn")}
                  />
                )}
              </ListSection>
            )}
          </>
        )}
      </SheetFormScrollView>
    </Sheet>
  );
}
