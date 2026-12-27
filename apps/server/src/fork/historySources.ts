import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/** The agents whose conversations `ForkHistory` shows by itself. T3 Code's own import skips them. */
export class HistorySources extends Context.Reference<ReadonlySet<AgentSessionSource>>(
  "t3/fork/HistorySources",
  { defaultValue: () => new Set() },
) {}

export const layer = Layer.succeed(
  HistorySources,
  new Set<AgentSessionSource>(["claudeAgent", "codex"]),
);
