import * as NodeServices from "@effect/platform-node/NodeServices";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { claudeRateLimitEventToUpdate } from "../provider/claudeUsageLimits.ts";
import {
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "../provider/providerStatusCache.ts";
import { withTokenLimits } from "./claudeTokenLimits.ts";

const hostPath = process.env.PATH;
const decodeSettings = Schema.decodeEffect(ClaudeSettings);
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

/** The same account a moment before, as Claude Code names it in the answer to a message. */
const room = {
  status: "allowed",
  resetsAt: reset / 1000,
  rateLimitType: "seven_day",
  unifiedWindows: {
    seven_day: { utilization: 0.31, resetsAt: reset / 1000, status: "allowed" },
  },
} as SDKRateLimitInfo;

// Every account switch depends on these readings, and T3 has none for a setup token.
it.effect("reads a setup token's limits from its answers, over checks and restarts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cacheDir = yield* fs.makeTempDirectoryScoped({ prefix: "fork-token-limits-" });
    const claude = `${cacheDir}/claude`;
    yield* fs.writeFileString(claude, '#!/bin/sh\necho asked >> "$0.log"\ncat "$0.answer"\n');
    yield* fs.chmod(claude, 0o755);
    const answers = (message: object) =>
      fs.writeFileString(`${claude}.answer`, `not a message\n${JSON.stringify(message)}\n`);
    const settings = yield* decodeSettings({ binaryPath: claude });
    const start = Effect.fnUntraced(function* (token: string) {
      const account = yield* withTokenLimits({
        instanceId,
        settings,
        cacheDir,
        cwd: cacheDir,
        environment: { PATH: hostPath, CLAUDE_CODE_OAUTH_TOKEN: token },
      })(managed);
      const news = yield* Stream.toQueue(account.streamChanges, { capacity: "unbounded" });
      const hears = (isIt: (provider: ServerProvider) => boolean) =>
        Queue.take(news).pipe(Effect.repeat({ until: isIt }));
      return { ...account, hears };
    });
    const used = (provider: ServerProvider) =>
      provider.usageLimits?.windows.map((window) => [
        window.id,
        window.usedPercent,
        window.resetsAt,
      ]);

    yield* answers({ type: "rate_limit_event", rate_limit_info: room });
    const account = yield* start("token-a");
    const first = yield* account.hears(({ usageLimits }) => usageLimits?.windows.length === 1);
    expect(used(first)).toEqual([["seven_day", 31, "2026-12-30T10:00:00.000Z"]]);

    const update = claudeRateLimitEventToUpdate(usedUp, { overageIncluded: undefined });
    yield* account.applyUsageLimits({ ...update!, checkedAt });
    const read = yield* account.refresh;
    expect(read.auth.email).toBeUndefined();
    expect(used(read)).toEqual([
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
    const restarted = yield* start("token-a");
    expect((yield* restarted.getSnapshot).usageLimits).toEqual(read.usageLimits);

    yield* answers({ type: "result", subtype: "success", is_error: true, api_error_status: 401 });
    const other = yield* start("token-b");
    const refused = yield* other.hears(({ auth }) => auth.status === "unauthenticated");
    expect(used(refused)).toEqual([]);
    yield* answers({ type: "rate_limit_event", rate_limit_info: room });
    yield* TestClock.adjust("1 second");
    yield* other.refreshUsage!({ fresh: true });
    const accepted = yield* other.getSnapshot;
    expect([accepted.auth.status, used(accepted)]).toEqual(["authenticated", used(first)]);
    // The account with a reading was not asked again when it started.
    expect(yield* fs.readFileString(`${claude}.log`)).toBe("asked\n".repeat(3));

    yield* TestClock.setTime(reset);
    const unused = yield* restarted.hears(({ usageLimits }) => usageLimits !== undefined);
    expect(unused.usageLimits?.checkedAt).toBe(checkedAt);
    expect(used(unused)).toEqual([
      ["seven_day", 0, "2027-01-06T10:00:00.000Z"],
      ["seven_day_fable", 0, "2027-01-06T10:00:00.000Z"],
      ["seven_day_scope_0123456789ab", 0, "2027-01-06T10:00:00.000Z"],
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
