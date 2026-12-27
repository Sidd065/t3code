import * as NodeServices from "@effect/platform-node/NodeServices";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

import { claudeRateLimitEventToUpdate } from "../provider/claudeUsageLimits.ts";
import {
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "../provider/providerStatusCache.ts";
import { withTokenLimits } from "./claudeTokenLimits.ts";

const instanceId = ProviderInstanceId.make("claude_work");
const driver = ProviderDriverKind.make("claudeAgent");
const reset = Date.parse("2026-12-30T10:00:00.000Z");
const checkedAt = "2026-12-27T14:58:37.000Z";

/** What T3's own check says about a setup token, with an email left by another sign-in. */
const checked: ServerProvider = {
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "2.1.358",
  status: "ready",
  auth: { status: "authenticated", email: "someone.else@example.com" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" }),
};
const managed: ManagedServerProvider = {
  resolveMaintenance: () => Effect.die("not asked for"),
  getSnapshot: Effect.succeed(checked),
  refresh: Effect.succeed(checked),
  streamChanges: Stream.empty,
  applyUsageLimits: () => Effect.die("T3 drops the reports of a setup token"),
};

/** As Claude Code 2.1 reports it, for a token whose week is used up. */
const usedUp = {
  status: "rejected",
  resetsAt: reset / 1000,
  rateLimitType: "seven_day",
  overageStatus: "rejected",
  unifiedWindows: {
    seven_day: { utilization: 1, resetsAt: reset / 1000, status: "rejected" },
  },
  usageScopes: {
    others: {
      "264d05e766ec": { utilization: 0.4, resets_at: reset / 1000, at_limit: false },
      "0123456789ab": { utilization: 1.2, resets_at: reset / 1000, at_limit: true },
    },
  },
} as SDKRateLimitInfo;

// Every account switch depends on these readings, and T3 has none for a setup token.
it.effect("reads a setup token's limits from its turns, over checks and restarts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cacheDir = yield* fs.makeTempDirectoryScoped({ prefix: "fork-token-limits-" });
    const start = (token: string) =>
      withTokenLimits({
        instanceId,
        cacheDir,
        environment: { CLAUDE_CODE_OAUTH_TOKEN: token },
      })(managed);
    const account = yield* start("token-a");
    expect((yield* account.getSnapshot).usageLimits?.windows).toEqual([]);

    const update = claudeRateLimitEventToUpdate(usedUp, { overageIncluded: undefined });
    yield* account.applyUsageLimits({ ...update!, checkedAt });
    const read = yield* account.refresh;
    expect(read.auth.email).toBeUndefined();
    expect(
      read.usageLimits?.windows.map(({ id, usedPercent, resetsAt }) => [id, usedPercent, resetsAt]),
    ).toEqual([
      ["seven_day", 100, "2026-12-30T10:00:00.000Z"],
      ["seven_day_fable", 40, "2026-12-30T10:00:00.000Z"],
      ["seven_day_scope_0123456789ab", 100, "2026-12-30T10:00:00.000Z"],
    ]);
    const blocking = (now: number) => exhaustedUsageWindow(read, now, "claude-fable-5-2")?.id;
    expect([blocking(reset - 1), blocking(reset + 1)]).toEqual(["seven_day", undefined]);

    yield* writeProviderStatusCache({
      filePath: yield* resolveProviderStatusCachePath({ cacheDir, instanceId }),
      provider: read,
    });
    expect((yield* (yield* start("token-a")).getSnapshot).usageLimits).toEqual(read.usageLimits);
    expect((yield* (yield* start("token-b")).getSnapshot).usageLimits?.windows).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
