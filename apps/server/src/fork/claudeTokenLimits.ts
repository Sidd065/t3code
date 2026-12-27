// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous one-way hash, as in the rest of the server
import * as NodeCrypto from "node:crypto";

import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ManagedServerProvider,
  ProviderUsageLimitsReport,
} from "@t3tools/provider-core/server/snapshot";
import { makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  readProviderStatusCache,
  resolveProviderStatusCachePath,
} from "../provider/providerStatusCache.ts";

/** An unchanged reading republishes the account this often, only to show that it is recent. */
const SAME_READING_MILLIS = 5 * 60_000;

/** Unkeyed, so one setup token has the same name on every machine. */
const tokenFingerprint = (token: string) =>
  NodeCrypto.createHash("sha256").update(`claude-oauth-token\0${token}`).digest("hex");

function mergeReading(
  previous: ServerProviderUsageLimits | undefined,
  report: ProviderUsageLimitsReport,
  fingerprint: string,
): ServerProviderUsageLimits | undefined {
  if (report.windows.length === 0) return previous;
  const now = Date.parse(report.checkedAt);
  const windows = new Map(
    // A limit that no longer comes with the reports leaves with its reset.
    previous?.windows
      .filter((window) => window.resetsAt === undefined || Date.parse(window.resetsAt) > now)
      .map((window) => [window.id, window] as const),
  );
  for (const window of report.windows) {
    windows.set(window.id, { ...windows.get(window.id), ...window });
  }
  const next = {
    ...makeUsageLimits({ checkedAt: report.checkedAt, windows: windows.values() }),
    credentialFingerprint: fingerprint,
  };
  return previous !== undefined &&
    now - Date.parse(previous.checkedAt) < SAME_READING_MILLIS &&
    Equal.equals(previous.windows, next.windows)
    ? previous
    : next;
}

/**
 * The limits of an account that is only a setup token. Claude refuses usage calls to such a token,
 * so T3's check finds "unsupported" limits and then drops what the account's own turns report. Here
 * those reports are the reading: it outlives checks and restarts, and belongs to the token.
 */
export const withTokenLimits = (input: {
  readonly instanceId: ProviderInstanceId;
  readonly environment: NodeJS.ProcessEnv;
  readonly cacheDir: string;
}) =>
  Effect.fn("fork.withTokenLimits")(function* (managed: ManagedServerProvider) {
    const token = input.environment.CLAUDE_CODE_OAUTH_TOKEN?.trim();
    if (!token) return managed;
    const fingerprint = tokenFingerprint(token);
    const cached = yield* resolveProviderStatusCachePath(input).pipe(
      Effect.flatMap(readProviderStatusCache),
    );
    const last = cached?.usageLimits;
    const reading = yield* SubscriptionRef.make(
      last?.credentialFingerprint === fingerprint && last.windows.length > 0 ? last : undefined,
    );
    const show = (
      provider: ServerProvider,
      limits: ServerProviderUsageLimits | undefined,
    ): ServerProvider => {
      // The token is the account. An email can only come from another sign-in of this machine.
      const { email: _email, workspaceId: _workspaceId, ...auth } = provider.auth;
      return {
        ...provider,
        auth,
        usageLimits: limits ?? {
          checkedAt: provider.checkedAt,
          windows: [],
          credentialFingerprint: fingerprint,
          unavailable: {
            reason: "probeFailed",
            message: "Limits appear after this account's next message.",
          },
        },
      };
    };
    const shown = (provider: ServerProvider) =>
      Effect.map(SubscriptionRef.get(reading), (limits) => show(provider, limits));
    return {
      ...managed,
      getSnapshot: Effect.flatMap(managed.getSnapshot, shown),
      refresh: Effect.flatMap(managed.refresh, shown),
      refreshUsage: () => Effect.void,
      streamChanges: Stream.merge(
        managed.streamChanges,
        SubscriptionRef.changes(reading).pipe(
          Stream.drop(1),
          // The first check publishes the account, and the reading with it.
          Stream.filterEffect(() =>
            Effect.map(managed.isAwaitingFirstCheck ?? Effect.succeed(false), (awaits) => !awaits),
          ),
          Stream.mapEffect(() => managed.getSnapshot),
        ),
      ).pipe(Stream.mapEffect(shown)),
      applyUsageLimits: (report) =>
        SubscriptionRef.updateSome(reading, (previous) => {
          const next = mergeReading(previous, report, fingerprint);
          return next === previous ? Option.none() : Option.some(next);
        }),
    } satisfies ManagedServerProvider;
  });
