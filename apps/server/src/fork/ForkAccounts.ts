/**
 * What the accounts' own turns showed: which one refused a model or its sign-in, and which one the
 * threads leave. The provider's own readings stay in T3 Code's provider list.
 */
import {
  type ForkAccountMark,
  type ForkAccountMarks,
  ForkAccountMarks as Marks,
  type ForkAccountsNews,
} from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { newestMark } from "@t3tools/shared/fork/accounts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ForkDocument from "./ForkDocument.ts";

const MINUTE_MS = 60_000;
/** Without a reset, an account is tried again after these pauses, and then after the last one. */
const GUESSES_MS = [15, 30, 60, 120, 300].map((minutes) => minutes * MINUTE_MS);

const iso = (epochMillis: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMillis));

export class ForkAccounts extends Context.Service<
  ForkAccounts,
  {
    readonly get: Effect.Effect<ForkAccountMarks>;
    /** The present marks, then again after each change. */
    readonly changes: Stream.Stream<ForkAccountMarks>;
    /** The account refused a turn at `at` because a limit is used up. */
    readonly usedUp: (input: {
      readonly selection: ModelSelection;
      readonly at: number;
      readonly resetAt: number | null;
    }) => Effect.Effect<void>;
    /** The account refused its sign-in at `at`. */
    readonly signedOut: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly at: number;
      readonly credential: string | undefined;
    }) => Effect.Effect<void>;
    /** A turn that started at `startedAt` worked, so the account has room and is signed in. */
    readonly worked: (input: {
      readonly selection: ModelSelection;
      readonly startedAt: number;
      readonly at: number;
    }) => Effect.Effect<void>;
    /** Until then, threads that stop on this account go on without a wait. */
    readonly follow: (instanceId: ProviderInstanceId, until: number) => Effect.Effect<void>;
    /** Takes over what is newer than what this machine knows. */
    readonly learn: (news: ForkAccountsNews) => Effect.Effect<void>;
  }
>()("t3/fork/ForkAccounts") {}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Marks));
const encode = Schema.encodeEffect(Schema.fromJsonString(Marks));

const readAt = (limits: ServerProviderUsageLimits | undefined) =>
  limits?.windows.length ? Date.parse(limits.checkedAt) : 0;

const make = Effect.gen(function* () {
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const document = yield* ForkDocument.open<ForkAccountMarks>({
    key: "accounts",
    empty: {},
    decode,
    encode,
  });
  /** An unsaved mark costs one refused turn, so it never fails the caller. */
  const change = (
    instanceId: ProviderInstanceId,
    next: (mark: ForkAccountMark) => ForkAccountMark,
  ) =>
    document
      .modify((marks) => {
        const before = marks[instanceId] ?? {};
        const mark = next(before);
        return mark === before ? marks : { ...marks, [instanceId]: mark };
      })
      .pipe(
        Effect.catch((cause) => Effect.logError("fork.account-not-saved", { instanceId, cause })),
        Effect.asVoid,
      );

  const usedUp: ForkAccounts["Service"]["usedUp"] = Effect.fn("ForkAccounts.usedUp")(
    ({ selection: { instanceId, model }, at, resetAt }) =>
      change(instanceId, (mark) => {
        const before = mark.usedUp?.[model];
        if (before !== undefined && Date.parse(before.at) >= at) return mark;
        const refuse = (refusal: { readonly until: string; readonly guess?: number }) => ({
          ...mark,
          usedUp: { ...mark.usedUp, [model]: { at: iso(at), ...refusal } },
        });
        if (resetAt !== null && resetAt > at) return refuse({ until: iso(resetAt) });
        // Other threads that ran into the same limit say nothing new about when it ends.
        if (before !== undefined && Date.parse(before.until) >= at) return mark;
        const guess = (before?.guess ?? 0) + 1;
        const wait = GUESSES_MS[Math.min(guess, GUESSES_MS.length) - 1]!;
        return refuse({ until: iso(at + wait), guess });
      }),
  );

  const signedOut: ForkAccounts["Service"]["signedOut"] = Effect.fn("ForkAccounts.signedOut")(
    ({ instanceId, at, credential }) =>
      change(instanceId, (mark) => {
        const known = Date.parse(mark.signedOut?.at ?? mark.signedInAt ?? "");
        if (known >= at) return mark;
        return {
          ...mark,
          signedOut: { at: iso(at), ...(credential === undefined ? {} : { credential }) },
        };
      }),
  );

  const worked: ForkAccounts["Service"]["worked"] = Effect.fn("ForkAccounts.worked")(
    ({ selection: { instanceId, model }, startedAt, at }) =>
      change(instanceId, (mark) => {
        const refused = mark.usedUp?.[model];
        const hasRoom =
          refused !== undefined &&
          (Date.parse(refused.until) > at || refused.guess !== undefined) &&
          startedAt > Date.parse(refused.at);
        const signedIn = mark.signedOut !== undefined && startedAt > Date.parse(mark.signedOut.at);
        if (!hasRoom && !signedIn) return mark;
        const { followUntil: _follow, signedOut: refusal, ...rest } = mark;
        return {
          ...rest,
          ...(hasRoom
            ? { usedUp: { ...mark.usedUp, [model]: { at: iso(at), until: iso(at) } } }
            : {}),
          ...(signedIn
            ? { signedInAt: iso(at) }
            : refusal === undefined
              ? {}
              : { signedOut: refusal }),
        };
      }),
  );

  const follow: ForkAccounts["Service"]["follow"] = Effect.fn("ForkAccounts.follow")(
    (instanceId, until) =>
      change(instanceId, (mark) =>
        Date.parse(mark.followUntil ?? "") >= until ? mark : { ...mark, followUntil: iso(until) },
      ),
  );

  const learnLimits = Effect.fnUntraced(function* (
    instanceId: ProviderInstanceId,
    limits: ServerProviderUsageLimits,
  ) {
    const instance = yield* instances.getInstance(instanceId);
    if (instance === undefined) return;
    const { usageLimits: known } = yield* instance.snapshot.getSnapshot;
    if (
      limits.credentialFingerprint === undefined ||
      limits.credentialFingerprint !== known?.credentialFingerprint ||
      readAt(limits) <= readAt(known)
    ) {
      return;
    }
    const { checkedAt, windows } = limits;
    yield* instance.snapshot.applyUsageLimits({ checkedAt, windows });
  });

  const learn: ForkAccounts["Service"]["learn"] = Effect.fn("ForkAccounts.learn")(function* (news) {
    for (const [key, { mark: other, limits }] of Object.entries(news)) {
      const instanceId = ProviderInstanceId.make(key);
      if (limits !== undefined) yield* learnLimits(instanceId, limits);
      if (other === undefined) continue;
      yield* change(instanceId, (mark) => {
        const newest = newestMark(mark, other);
        return Equal.equals(newest, mark) ? mark : newest;
      });
    }
  });

  return ForkAccounts.of({
    get: document.get,
    changes: document.changes,
    usedUp,
    signedOut,
    worked,
    follow,
    learn,
  });
});

export const layer = Layer.effect(ForkAccounts, make);
