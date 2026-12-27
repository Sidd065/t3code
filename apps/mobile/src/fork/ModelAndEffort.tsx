import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  selectableProviderOptionChoices,
} from "@t3tools/shared/model";

import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { ListSection } from "../components/ui/ListSection";
import { ListToggleRow } from "../components/ui/ListToggleRow";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { CatalogPicker } from "../features/settings/CatalogPicker";
import { SettingsSelectRow } from "../features/settings/components/SettingsSelectRow";
import { buildModelOptions, groupByProvider, type ModelOption } from "../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../lib/providerOptions";
import { useEnvironmentServerConfig } from "../state/entities";

/** A list that fits on the screen needs no search. */
const SHORT_LIST = 8;

/** The machine's models, and the picked one with its options as they stand. */
function useModels(environmentId: EnvironmentId | null, value: ModelSelection | null) {
  const options = buildModelOptions(
    useEnvironmentServerConfig(environmentId),
    value,
    undefined,
    null,
  );
  const picked = options.find(
    ({ selection }) =>
      selection.instanceId === value?.instanceId && selection.model === value.model,
  );
  const traits = resolveProviderOptionDescriptors({
    capabilities: picked?.capabilities,
    selections: value?.options,
  });
  return { options, picked, traits };
}

/** The model and its effort in a few words. */
export function useModelLabel(
  environmentId: EnvironmentId | null,
  value: ModelSelection | null,
): string {
  const { picked, traits } = useModels(environmentId, value);
  const effort = traits
    .filter(isReasoningControl)
    .map((trait) => getProviderOptionCurrentLabel(trait));
  return [picked?.label ?? value?.model, ...effort].filter(Boolean).join(", ");
}

function Models({
  title,
  models,
  picked,
  onPick,
}: {
  readonly title: string;
  readonly models: ReadonlyArray<ModelOption>;
  readonly picked: ModelOption | undefined;
  readonly onPick: (option: ModelOption) => void;
}) {
  if (models.length > SHORT_LIST) {
    return (
      <CatalogPicker
        items={models.map((option) => ({ id: option.key, name: option.label, option }))}
        value={picked?.key ?? ""}
        onChange={({ option }) => onPick(option)}
        title={title}
        searchLabel="Search models"
        placeholder="Search models"
        empty="No models match"
        showAllLabel={(count) => `Show all ${count} models`}
        describe={({ option }) => option.subtitle || undefined}
      />
    );
  }
  return (
    <ListSection title={title} separated>
      {models.map((option) => (
        <ListChoiceRow
          key={option.key}
          label={option.label}
          {...(option.subtitle ? { description: option.subtitle } : {})}
          selected={option.key === picked?.key}
          disabled={option.isUnavailable === true}
          onPress={() => onPick(option)}
        />
      ))}
    </ListSection>
  );
}

/** Picks a model, and the effort that goes with it, from some of a machine's accounts. */
export function ModelAndEffort({
  environmentId,
  instanceIds,
  value,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly value: ModelSelection | null;
  readonly onChange: (value: ModelSelection) => void;
}) {
  const { options, picked, traits } = useModels(environmentId, value);
  const groups = groupByProvider(
    options.filter(({ selection }) => instanceIds.includes(selection.instanceId)),
  );
  const setTrait = (id: string, next: string | boolean) => {
    const changed = applyProviderOptionSelection(traits, { id, value: next });
    if (value !== null && changed !== null) onChange({ ...value, options: changed });
  };
  return (
    <SheetFormScrollView>
      {picked === undefined || traits.length === 0 ? null : (
        <ListSection title={picked.label} separated>
          {traits.map((trait) =>
            trait.type === "boolean" ? (
              <ListToggleRow
                key={trait.id}
                label={trait.label}
                value={trait.currentValue === true}
                onValueChange={(next) => setTrait(trait.id, next)}
              />
            ) : (
              <SettingsSelectRow
                key={trait.id}
                label={trait.label}
                value={getProviderOptionCurrentLabel(trait) ?? ""}
                actions={selectableProviderOptionChoices(trait).map(({ id, label }) => ({
                  id,
                  title: label,
                  state: id === getProviderOptionCurrentValue(trait) ? "on" : "off",
                }))}
                onSelect={(id) => setTrait(trait.id, id)}
              />
            ),
          )}
        </ListSection>
      )}
      {groups.map(({ providerKey, providerLabel, models }) => (
        <Models
          key={providerKey}
          title={groups.length > 1 ? providerLabel : "Model"}
          models={models}
          picked={picked}
          onPick={({ selection }) => onChange(selection)}
        />
      ))}
    </SheetFormScrollView>
  );
}
