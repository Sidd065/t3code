import {
  ownSettings,
  permissionTimer,
  supportsPermissionAction,
} from "@t3tools/client-runtime/fork/settings";
import type {
  ForkWaits,
  ForkSettingsPatch,
  ForkWaitCategory,
  ForkWaitMinutes,
} from "@t3tools/contracts/fork/settings";
import { PERMISSION_ACTIONS, WAIT_SETTINGS } from "@t3tools/shared/fork/waitText";
import { useState } from "react";

import { commitNumberFieldOnEnter } from "../components/settings/commitNumberFieldOnEnter";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import type { SettingsSearchItem } from "../components/settings/settingsSearch";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../components/ui/number-field";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { useChangeForkSettings, useForkMachines } from "./state";

const START_MINUTES = 10;
const KINDS = { now: "At once", after: "After", never: "Never" } as const;
type Kind = keyof typeof KINDS;
const kindOf = (minutes: ForkWaitMinutes): Kind =>
  minutes === null ? "never" : minutes === 0 ? "now" : "after";

function WaitControl({
  title,
  minutes,
  onChange,
}: {
  readonly title: string;
  readonly minutes: ForkWaitMinutes;
  readonly onChange: (minutes: ForkWaitMinutes) => Promise<boolean>;
}) {
  // Show the edit only while saving. A later change from another device can restore
  // the old duration and must not bring the draft back with it.
  const [draft, setDraft] = useState<{
    readonly of: ForkWaitMinutes;
    readonly to: ForkWaitMinutes;
  } | null>(null);
  const shown = draft?.of === minutes ? draft.to : minutes;
  const change = async (to: ForkWaitMinutes) => {
    if (to === minutes) return;
    const edit = { of: minutes, to };
    setDraft(edit);
    await onChange(to).finally(() => setDraft((current) => (current === edit ? null : current)));
  };
  const kind = kindOf(shown);
  return (
    <div className="flex w-full items-center justify-end gap-2">
      {kind === "after" ? (
        <>
          <NumberField
            key={shown}
            defaultValue={shown ?? START_MINUTES}
            min={1}
            max={525_600}
            step={5}
            smallStep={1}
            size="sm"
            className="w-32 shrink-0"
            onValueCommitted={(next) => void change(next === null ? minutes : Math.round(next))}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={`Fewer minutes: ${title}`} />
              <NumberFieldInput
                aria-label={`Minutes: ${title}`}
                onKeyDown={commitNumberFieldOnEnter}
              />
              <NumberFieldIncrement aria-label={`More minutes: ${title}`} />
            </NumberFieldGroup>
          </NumberField>
          <span className="text-sm text-muted-foreground">min</span>
        </>
      ) : null}
      <Select
        value={kind}
        onValueChange={(next) => {
          if (next === "now") void change(0);
          if (next === "never") void change(null);
          if (next === "after") void change(START_MINUTES);
        }}
      >
        <SelectTrigger size="sm" className="min-w-24" aria-label={title}>
          <SelectValue>{(value: Kind | null) => (value === null ? "" : KINDS[value])}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {(["now", "after", "never"] as const).map((value) => (
            <SelectItem key={value} value={value}>
              {KINDS[value]}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

/** Whether these settings stand in for T3 Code's own ones about limits. */
export const useHasWaitSettings = () => ownSettings(useForkMachines()) !== null;

const REPLACED_SETTINGS: ReadonlySet<string> = new Set([
  "auto-resume-limited-threads",
  "snooze-limited-threads",
  "fallback-model",
]);

export function useSearchItemsInUse(items: ReadonlyArray<SettingsSearchItem>) {
  const isReplaced = useHasWaitSettings();
  return isReplaced ? items.filter(({ id }) => !REPLACED_SETTINGS.has(id)) : items;
}

/** How long a thread that stopped waits for the owner, one time for each kind of stop. */
export function WaitSettings() {
  const machines = useForkMachines();
  const own = ownSettings(machines);
  const changeSettings = useChangeForkSettings();
  if (own === null) return null;
  return (
    <WaitSettingsForm
      waits={own.settings.waits}
      supportsAction={supportsPermissionAction(own, machines)}
      changeSettings={changeSettings}
    />
  );
}

export function WaitSettingsForm({
  waits,
  supportsAction,
  changeSettings,
}: {
  readonly waits: ForkWaits;
  readonly supportsAction: boolean;
  readonly changeSettings: (patch: Pick<ForkSettingsPatch, "waits">) => Promise<boolean>;
}) {
  const [savingPermission, setSavingPermission] = useState(false);
  const permission = permissionTimer(waits, supportsAction);
  const savePermission = (next: NonNullable<ForkSettingsPatch["waits"]>) => {
    if (savingPermission) return Promise.resolve(false);
    setSavingPermission(true);
    return changeSettings({ waits: next }).finally(() => setSavingPermission(false));
  };
  return (
    <SettingsSection
      id="waits"
      title="When you don't answer"
      description="How long a thread waits for you before it continues by itself. The same on all your machines."
    >
      {(Object.keys(WAIT_SETTINGS) as Array<ForkWaitCategory & keyof typeof WAIT_SETTINGS>).map(
        (category) => {
          const { title, outcome } = WAIT_SETTINGS[category];
          const isPermission = category === "permissionRequest";
          return (
            <SettingsRow
              key={category}
              title={title}
              description={isPermission ? `${outcome} ${permission.description}` : outcome}
              control={
                <div
                  className="flex flex-col items-end gap-2 inert:opacity-50"
                  inert={isPermission && savingPermission}
                  aria-busy={isPermission && savingPermission}
                >
                  <WaitControl
                    title={title}
                    minutes={waits[category]}
                    onChange={(minutes) =>
                      isPermission
                        ? savePermission(permission.minutesPatch(minutes))
                        : changeSettings({ waits: { [category]: minutes } })
                    }
                  />
                  {isPermission && permission.supported ? (
                    <Select
                      items={PERMISSION_ACTIONS}
                      value={permission.action}
                      onValueChange={(permissionAction) => {
                        if (permissionAction !== null && permissionAction !== permission.action) {
                          void savePermission({ permissionAction });
                        }
                      }}
                    >
                      <SelectTrigger
                        aria-label="Permission timeout action"
                        size="sm"
                        className="min-w-24"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {PERMISSION_ACTIONS.map(({ value, label }) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : null}
                </div>
              }
            />
          );
        },
      )}
    </SettingsSection>
  );
}
