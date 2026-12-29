import { describe, expect, it } from "vite-plus/test";

import { v2Now, v2Projection } from "../state/orchestrationV2TestFixtures.ts";
import { commandStopLabel, commandStopsOf } from "./commandStops.ts";

describe("commandStopLabel", () => {
  const command = { taskId: "tests", kind: "command" } as const;
  const labelOf = (
    driver: string,
    statuses: ReadonlyArray<string>,
    task: Parameters<typeof commandStopLabel>[1],
  ) =>
    commandStopLabel(
      commandStopsOf({
        ...v2Projection,
        thread: { ...v2Projection.thread, activeProviderThreadId: "agent" },
        providerThreads: [
          { id: "left", driver: "grok" },
          { id: "agent", driver },
        ],
        runs: statuses.map((status) => ({
          status,
          startedAt: status === "queued" || status === "cancelled" ? null : v2Now,
        })),
      } as unknown as typeof v2Projection),
      task,
    );

  it.each([
    [["running"], "Stop and continue"],
    [["completed", "queued"], "Stop and continue"],
    // A message that left the queue never ran.
    [["completed", "cancelled"], "Stop and continue"],
    [["completed", "failed"], "Stop"],
    [["interrupted", "cancelled"], "Stop"],
  ])("promises to continue only where the server does (%j)", (statuses, label) => {
    expect(labelOf("claudeAgent", statuses, { ...command, awaited: true })).toBe(label);
    expect(labelOf("claudeAgent", statuses, command)).toBe("Stop");
  });

  it("offers nothing that the agent cannot do", () => {
    expect(labelOf("grok", ["running"], command)).toBeNull();
    const job = { taskId: "claude-session-cron:1", kind: "command" } as const;
    expect(labelOf("claudeAgent", ["running"], job)).toBeNull();
    expect(labelOf("claudeAgent", ["running"], { taskId: "helper", kind: "subagent" })).toBeNull();
  });
});
