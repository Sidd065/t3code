import { goOnWith, type StandIns, standInSelection } from "@t3tools/client-runtime/fork/standIns";
import type { ForkWhenAllUsedUp } from "@t3tools/contracts/fork/accounts";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { ModelAndEffort } from "./ModelAndEffort";

const RULES = {
  asSet: "As set for all threads",
  waitForReset: "Wait for the reset",
  goOn: "Continue with",
} as const;
type Rule = keyof typeof RULES;

/** Waits for the first reset, or continues with a model of another provider. */
export function WhenAllUsedUpSelect({
  label,
  standIns,
  value,
  isChoosing,
  onChoosing,
  onChange,
  canBeAsSet = false,
}: {
  readonly label: string;
  readonly standIns: StandIns | null;
  /** Null: as set for all threads. */
  readonly value: ForkWhenAllUsedUp | null;
  /** "Continue with" is picked, and its model is still missing. */
  readonly isChoosing: boolean;
  readonly onChoosing: (isChoosing: boolean) => void;
  readonly onChange: (value: ForkWhenAllUsedUp | null) => void;
  readonly canBeAsSet?: boolean;
}) {
  const rule: Rule = isChoosing ? "goOn" : (value?.type ?? "asSet");
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      <Select
        value={rule}
        onValueChange={(next) => {
          onChoosing(next === "goOn" && value?.type !== "goOn");
          if (next === "asSet") onChange(null);
          if (next === "waitForReset") onChange({ type: "waitForReset" });
        }}
      >
        <SelectTrigger size="sm" className="w-auto" aria-label={label}>
          <SelectValue>
            {(picked: Rule | null) => (picked === null ? "" : RULES[picked])}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {canBeAsSet ? <SelectItem value="asSet">{RULES.asSet}</SelectItem> : null}
          <SelectItem value="waitForReset">{RULES.waitForReset}</SelectItem>
          <SelectItem value="goOn" disabled={standIns === null}>
            Continue with another model
          </SelectItem>
        </SelectPopup>
      </Select>
      {rule === "goOn" && standIns !== null ? (
        <ModelAndEffort
          environmentId={standIns.environmentId}
          instanceIds={standIns.accounts.map(({ instanceId }) => instanceId)}
          value={standInSelection(standIns, value)}
          label="Model that takes over"
          emptyLabel={value?.type === "goOn" ? value.standIn.model : "Choose a model"}
          onChange={(selection) => {
            const next = goOnWith(standIns, selection);
            if (next === null) return;
            onChoosing(false);
            onChange(next);
          }}
        />
      ) : null}
    </div>
  );
}
