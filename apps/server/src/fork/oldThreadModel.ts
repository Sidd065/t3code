/** With which account, model and effort a conversation from outside of T3 Code goes on here. */
import { DEFAULT_MODEL, DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { selectionForNewThread } from "@t3tools/shared/fork/accounts";
import { resolveSelectableModel } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ForkAccounts from "./ForkAccounts.ts";
import * as ForkSettings from "./ForkSettings.ts";

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
/** What Claude Code, Codex and Pi call it. */
const EFFORT_OPTIONS = ["effort", "reasoningEffort", "thinking"];

/** The wanted effort, or the next lower one that the model has. */
function effortFor(
  model: ServerProviderModel | undefined,
  wanted: string | null,
): Pick<ModelSelection, "options"> {
  const option = model?.capabilities?.optionDescriptors?.find(
    ({ id, type }) => type === "select" && EFFORT_OPTIONS.includes(id),
  );
  if (wanted === null || option?.type !== "select") return {};
  const value = EFFORTS.slice(0, EFFORTS.indexOf(wanted) + 1).findLast((effort) =>
    option.options.some(({ id }) => id === effort),
  );
  return value === undefined ? {} : { options: [{ id: option.id, value }] };
}

export const make = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ForkSettings.ForkSettings;
  const marks = yield* ForkAccounts.ForkAccounts;

  return Effect.fn("oldThreadModel.pick")(function* (input: {
    readonly driver: ProviderDriverKind;
    /** An account that can go on with the conversation itself. Null: any account gets its text. */
    readonly account: ProviderInstanceId | null;
    /** The first one that the account offers counts. */
    readonly models: ReadonlyArray<string | null>;
    readonly effort: string | null;
  }) {
    const { driver, models, effort } = input;
    const all = (yield* registry.getProviders).filter((account) => account.driver === driver);
    const own =
      input.account === null
        ? all.find(({ enabled }) => enabled)
        : all.find(({ instanceId }) => instanceId === input.account);
    const offered = own?.models ?? [];
    const known = models.map((model) => resolveSelectableModel(driver, model, offered));
    const model =
      known.find((slug) => slug !== null) ?? DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL;
    const selection: ModelSelection = {
      instanceId: own?.instanceId ?? input.account ?? ProviderInstanceId.make(driver),
      model,
      ...effortFor(
        offered.find(({ slug }) => slug === model),
        effort,
      ),
    };
    const choice = {
      // Only accounts that share their folder can open each other's conversations.
      accounts: all.filter(
        ({ continuation }) => continuation?.groupKey === own?.continuation?.groupKey,
      ),
      lists: (yield* settings.get).accounts,
      marks: yield* marks.get,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    };
    return selectionForNewThread(choice, selection, { type: "waitForReset" });
  });
});

export type PickOldThreadModel = Effect.Success<typeof make>;
