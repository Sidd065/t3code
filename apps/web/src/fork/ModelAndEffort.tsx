import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";

import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { TraitsPicker } from "../components/chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../components/settings/settingsLayout";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { providerInstanceEntriesFor } from "../providerInstances";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { providersIgnoringCheckedAtAtom } from "../state/server";

/** Picks a model, and the effort that goes with it, from some of a machine's accounts. */
export function ModelAndEffort({
  environmentId,
  instanceIds,
  value,
  label,
  emptyLabel,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly value: ModelSelection | null;
  readonly label: string;
  readonly emptyLabel: string;
  readonly onChange: (value: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const entries = providerInstanceEntriesFor(providers, settings, null).filter(({ instanceId }) =>
    instanceIds.includes(instanceId),
  );
  const first = entries[0];
  if (first === undefined) return null;
  const shown = value ?? { instanceId: first.instanceId, model: first.models[0]?.slug ?? "" };
  const entry = entries.find(({ instanceId }) => instanceId === shown.instanceId);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={shown.instanceId}
        model={shown.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          shown.instanceId,
          shown.model,
        )}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        triggerAriaLabel={label}
        {...(value === null ? { triggerLabel: emptyLabel } : {})}
        onInstanceModelChange={(instanceId, model) =>
          onChange(pickModelSelection(value, instanceId, model))
        }
      />
      {value !== null && entry !== undefined ? (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={value.model}
          modelOptions={value.options ?? []}
          closeOnClick={false}
          allowPromptInjectedEffort={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) =>
            onChange(createModelSelection(value.instanceId, value.model, options))
          }
        />
      ) : null}
    </div>
  );
}
