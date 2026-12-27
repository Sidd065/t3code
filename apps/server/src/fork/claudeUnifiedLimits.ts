import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import { claudeScopedWindowId } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const WEEK_MINS = 7 * 24 * 60;

/**
 * Claude Code lists every limit of the account in each rate-limit event, setup tokens included. The
 * pinned SDK does not type these fields, so they are read structurally, entry by entry.
 */
const decodeUnifiedLimits = Schema.decodeUnknownOption(
  Schema.Struct({
    unifiedWindows: Schema.Record(Schema.String, Schema.Unknown),
    usageScopes: Schema.optional(
      Schema.Struct({
        claimed: Schema.optional(Schema.Unknown),
        others: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    ),
  }),
);
/** Utilization is a share of the limit, and can pass 1. */
const decodeWindow = Schema.decodeUnknownOption(
  Schema.Struct({
    utilization: Schema.Finite,
    resetsAt: Schema.optional(Schema.Finite),
    status: Schema.optional(Schema.String),
  }),
);
const decodeScope = Schema.decodeUnknownOption(
  Schema.Struct({
    usage_scope: Schema.optional(Schema.String),
    utilization: Schema.Finite,
    resets_at: Schema.optional(Schema.Finite),
    at_limit: Schema.optional(Schema.Boolean),
  }),
);

/** The allowance of the one model with its own weekly limit, unless a usage check named it. */
const OWN_LIMIT_MODEL = "Fable";
/** Claude Code names a model's allowance by this id, which is the same on every account. */
const SCOPE_NAMES: Readonly<Record<string, string>> = { "264d05e766ec": OWN_LIMIT_MODEL };

const resetTime = (epochSeconds: number | undefined) =>
  epochSeconds === undefined || epochSeconds <= 0
    ? {}
    : Option.match(DateTime.make(epochSeconds * 1000), {
        onNone: () => ({}),
        onSome: (time) => ({ resetsAt: DateTime.formatIso(time) }),
      });

const modelWindow = (
  name: string,
  usedPercent: number,
  resetsAt: number | undefined,
): ServerProviderUsageWindow => ({
  id: claudeScopedWindowId(name),
  kind: "weekly",
  label: name,
  windowDurationMins: WEEK_MINS,
  usedPercent,
  ...resetTime(resetsAt),
});

export function claudeUnifiedLimits(
  info: SDKRateLimitInfo,
  ownLimitModel: string | undefined,
): ProviderUsageLimitsUpdate | undefined {
  const unified = Option.getOrUndefined(decodeUnifiedLimits(info));
  if (unified === undefined) return undefined;
  const windows = new Map<string, ServerProviderUsageWindow>();
  const add = (window: ServerProviderUsageWindow) => windows.set(window.id, window);

  for (const [type, raw] of Object.entries(unified.unifiedWindows)) {
    const window = Option.getOrUndefined(decodeWindow(raw));
    if (window === undefined) continue;
    const used = window.status === "rejected" ? 100 : clampPercent(window.utilization * 100);
    switch (type) {
      case "five_hour":
        add({
          id: type,
          kind: "session",
          label: "Session",
          windowDurationMins: 5 * 60,
          usedPercent: used,
          ...resetTime(window.resetsAt),
        });
        break;
      case "seven_day":
        add({
          id: type,
          kind: "weekly",
          label: "Weekly",
          windowDurationMins: WEEK_MINS,
          usedPercent: used,
          ...resetTime(window.resetsAt),
        });
        break;
      case "seven_day_overage_included":
        add(modelWindow(ownLimitModel ?? OWN_LIMIT_MODEL, used, window.resetsAt));
        break;
      case "seven_day_opus":
        add(modelWindow("Opus", used, window.resetsAt));
        break;
      case "seven_day_sonnet":
        add(modelWindow("Sonnet", used, window.resetsAt));
        break;
    }
  }

  const { claimed, others } = unified.usageScopes ?? {};
  for (const [key, raw] of [["", claimed] as const, ...Object.entries(others ?? {})]) {
    const scope = Option.getOrUndefined(decodeScope(raw));
    const id = key || scope?.usage_scope;
    if (scope === undefined || !id) continue;
    const used = scope.at_limit === true ? 100 : clampPercent(scope.utilization * 100);
    const name = SCOPE_NAMES[id];
    add(
      name === undefined
        ? // No model carries this id in its name, so an unknown allowance is shown and blocks none.
          { ...modelWindow(`scope ${id}`, used, scope.resets_at), label: "One model" }
        : modelWindow(name, used, scope.resets_at),
    );
  }
  return windows.size > 0 ? { windows: [...windows.values()] } : undefined;
}
