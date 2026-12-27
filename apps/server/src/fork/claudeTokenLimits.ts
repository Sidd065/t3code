// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous one-way hash, as in the rest of the server
import * as NodeCrypto from "node:crypto";

import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ClaudeSettings } from "@t3tools/contracts/settings";
import type {
  ManagedServerProvider,
  ProviderUsageLimitsReport,
} from "@t3tools/provider-core/server/snapshot";
import { makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  readProviderStatusCache,
  resolveProviderStatusCachePath,
} from "../provider/providerStatusCache.ts";
import { askClaudeForLimits } from "./askClaudeForLimits.ts";

/** An unchanged reading republishes the account this often, only to show that it is recent. */
const SAME_READING_MILLIS = 5 * 60_000;

/** Unkeyed, so one setup token has the same name on every machine. */
const tokenFingerprint = (token: string) =>
  NodeCrypto.createHash("sha256").update(`claude-oauth-token\0${token}`).digest("hex");

function mergeReading(
  previous: ServerProviderUsageLimits | undefined,
  report: ProviderUsageLimitsReport,
  fingerprint: string,
  showsTime: boolean,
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
  return !showsTime &&
    previous !== undefined &&
    now - Date.parse(previous.checkedAt) < SAME_READING_MILLIS &&
    Equal.equals(previous.windows, next.windows)
    ? previous
    : next;
}

interface TokenState {
  readonly reading: ServerProviderUsageLimits | undefined;
  /** When Claude refused the token, unless it accepted it since. */
  readonly refusedAt: number | undefined;
  readonly isAsking: boolean;
}

function withoutReading({ refusedAt, isAsking }: TokenState): string {
  if (refusedAt !== undefined) return "Claude does not accept this account's token.";
  return isAsking
    ? "Asking Claude for this account's limits."
    : "Limits appear after this account's next message.";
}

/**
 * The limits of an account that is only a setup token. Claude refuses usage calls to such a token,
 * so T3's check finds "unsupported" limits and then drops what the account's own turns report. Here
 * those reports are the reading: it outlives checks and restarts, and belongs to the token. A token
 * without one is asked once, and again whenever the owner wants to know.
 */
export const withTokenLimits = (input: {
  readonly instanceId: ProviderInstanceId;
  readonly settings: ClaudeSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly cacheDir: string;
}) =>
  Effect.fn("fork.withTokenLimits")(function* (managed: ManagedServerProvider) {
    const token = input.environment.CLAUDE_CODE_OAUTH_TOKEN?.trim();
    if (!token) return managed;
    const fingerprint = tokenFingerprint(token);
    const services = yield* Effect.context<
      ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
    >();
    const cached = yield* resolveProviderStatusCachePath(input).pipe(
      Effect.flatMap(readProviderStatusCache),
    );
    const last = cached?.usageLimits;
    const state = yield* SubscriptionRef.make<TokenState>({
      reading:
        last?.credentialFingerprint === fingerprint && last.windows.length > 0 ? last : undefined,
      refusedAt: undefined,
      isAsking: false,
    });
    const show = (provider: ServerProvider, known: TokenState): ServerProvider => {
      // The token is the account. An email can only come from another sign-in of this machine.
      const { email: _email, workspaceId: _workspaceId, ...auth } = provider.auth;
      const message = withoutReading(known);
      return {
        ...provider,
        ...(known.refusedAt === undefined
          ? { auth }
          : { auth: { ...auth, status: "unauthenticated" }, status: "error", message }),
        usageLimits: known.reading ?? {
          checkedAt: provider.checkedAt,
          windows: [],
          credentialFingerprint: fingerprint,
          unavailable: { reason: "probeFailed", message },
        },
      };
    };
    const shown = (provider: ServerProvider) =>
      Effect.map(SubscriptionRef.get(state), (known) => show(provider, known));

    const learn = (report: ProviderUsageLimitsReport, isAnswer: boolean) =>
      SubscriptionRef.updateSome(state, (known) => {
        const { refusedAt } = known;
        const reading = mergeReading(
          known.reading,
          report,
          fingerprint,
          isAnswer || refusedAt !== undefined,
        );
        if (reading === known.reading) return Option.none();
        // Claude names limits only to a token that it accepts.
        const isAccepted = refusedAt === undefined || Date.parse(report.checkedAt) > refusedAt;
        return Option.some({
          ...known,
          reading,
          refusedAt: isAccepted ? undefined : refusedAt,
        });
      });
    const setAsking = (isAsking: boolean) =>
      SubscriptionRef.update(state, (known) => ({ ...known, isAsking }));
    const ask = Effect.gen(function* () {
      yield* setAsking(true);
      const answer = yield* askClaudeForLimits(input);
      const now = yield* DateTime.now;
      if (answer.type === "limits") {
        yield* learn({ ...answer.limits, checkedAt: DateTime.formatIso(now) }, true);
      } else if (answer.type === "refused") {
        const refusedAt = DateTime.toEpochMillis(now);
        yield* SubscriptionRef.update(state, (known) => ({ ...known, refusedAt }));
      }
    }).pipe(Effect.ensuring(setAsking(false)), Effect.provide(services));

    const isChecked = Effect.map(
      managed.isAwaitingFirstCheck ?? Effect.succeed(false),
      (awaits) => !awaits,
    );
    yield* Stream.merge(Stream.make(undefined), managed.streamChanges).pipe(
      Stream.filterEffect(() => isChecked),
      Stream.take(1),
      Stream.runDrain,
      Effect.andThen(Effect.zip(managed.getSnapshot, SubscriptionRef.get(state))),
      Effect.flatMap(([{ enabled, installed, auth }, { reading }]) =>
        enabled && installed && auth.status !== "unauthenticated" && reading === undefined
          ? ask
          : Effect.void,
      ),
      Effect.forkScoped,
    );

    return {
      ...managed,
      getSnapshot: Effect.flatMap(managed.getSnapshot, shown),
      refresh: Effect.flatMap(managed.refresh, shown),
      refreshUsage: ({ fresh = false } = {}) => (fresh ? ask : Effect.void),
      streamChanges: Stream.merge(
        managed.streamChanges,
        SubscriptionRef.changes(state).pipe(
          Stream.drop(1),
          // The first check publishes the account, and the reading with it.
          Stream.filterEffect(() => isChecked),
          Stream.mapEffect(() => managed.getSnapshot),
        ),
      ).pipe(Stream.mapEffect(shown)),
      applyUsageLimits: (report) => learn(report, false),
    } satisfies ManagedServerProvider;
  });
