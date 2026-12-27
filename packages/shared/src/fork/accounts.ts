/**
 * Which account of a provider a thread uses. Servers ask before a thread goes on by itself, and
 * clients ask for the accounts page and for new threads, so both give the same answer.
 *
 * The walk over the resets in `limitedUntil` follows Yarden-zamir/t3code (MIT).
 */
import {
  ForkAccountList,
  type ForkAccountMark,
  type ForkAccountMarks,
} from "@t3tools/contracts/fork/accounts";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";

import { exhaustedUsageWindow, windowLimitsModel } from "../usageLimits.ts";

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;

export type AccountRoom =
  | { readonly kind: "ready" }
  /** Without `until`, nobody named a reset. */
  | { readonly kind: "usedUp"; readonly until: number | null }
  | { readonly kind: "signedOut" }
  /** Switched off, not installed, or without the model. */
  | { readonly kind: "unavailable" };

/** The start values of a provider whose list nobody changed. */
export const DEFAULT_ACCOUNT_LIST = Schema.decodeSync(ForkAccountList)({});

export const offersModel = (account: ServerProvider, model: string): boolean =>
  account.models.some((entry) => entry.slug === model || entry.aliases?.includes(model) === true);

/** Asks again at each reset, because another limit can still be used up then. */
function limitedUntil(
  account: ServerProvider,
  model: string | null,
  now: number,
): number | null | undefined {
  let until: number | undefined;
  for (let at = now; ;) {
    const window = exhaustedUsageWindow(account, at, model);
    if (window === undefined) return until;
    const reset = Date.parse(window.resetsAt ?? "");
    if (!(reset > at)) return null;
    until = reset;
    at = reset;
  }
}

function isSignedOut(
  account: ServerProvider,
  mark: ForkAccountMark | undefined,
  now: number,
): boolean {
  if (account.auth.status === "unauthenticated") return true;
  const refused = mark?.signedOut;
  if (refused === undefined) return false;
  // Another sign-in than the refused one has not been tried yet. Without a name for it, the
  // account gets a new try each hour.
  return refused.credential === undefined
    ? now < Date.parse(refused.at) + HOUR_MS
    : refused.credential === account.usageLimits?.credentialFingerprint;
}

/** Whether the account can take a turn now. Without a model, only limits of the whole account count. */
export function accountRoom(
  account: ServerProvider,
  model: string | null,
  mark: ForkAccountMark | undefined,
  now: number,
): AccountRoom {
  if (!account.enabled || !account.installed || !isProviderAvailable(account)) {
    return { kind: "unavailable" };
  }
  if (model !== null && !offersModel(account, model)) return { kind: "unavailable" };
  if (isSignedOut(account, mark, now)) return { kind: "signedOut" };
  const reported = limitedUntil(account, model, now);
  const refused = Date.parse((model === null ? undefined : mark?.usedUp?.[model]?.until) ?? "");
  const until = refused > now ? Math.max(refused, reported ?? 0) : reported;
  return until === undefined ? { kind: "ready" } : { kind: "usedUp", until };
}

/**
 * What two machines know about one account. For each model and for the sign-in, the machine that
 * heard last from the provider is right.
 */
export function newestMark(a: ForkAccountMark, b: ForkAccountMark): ForkAccountMark {
  const usedUp = { ...a.usedUp };
  for (const [model, refusal] of Object.entries(b.usedUp ?? {})) {
    const other = usedUp[model];
    if (other === undefined || Date.parse(refusal.at) > Date.parse(other.at)) {
      usedUp[model] = refusal;
    }
  }
  const signIns = [a, b].flatMap(({ signedOut, signedInAt }) => [
    ...(signedOut === undefined ? [] : [{ at: signedOut.at, news: { signedOut } }]),
    ...(signedInAt === undefined ? [] : [{ at: signedInAt, news: { signedInAt } }]),
  ]);
  const signIn = signIns.sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0]?.news;
  const followUntil = [a.followUntil, b.followUntil]
    .filter((until) => until !== undefined)
    .sort((x, y) => Date.parse(y) - Date.parse(x))[0];
  return {
    ...(Object.keys(usedUp).length === 0 ? {} : { usedUp }),
    ...signIn,
    ...(followUntil === undefined ? {} : { followUntil }),
  };
}

/** When the account's week ends. A reading from an earlier week counts on in weeks. */
export function weekEnd(account: ServerProvider, now: number): number | null {
  const week = account.usageLimits?.windows.find(
    (window) =>
      window.kind === "weekly" && window.modelIds === undefined && windowLimitsModel(window, null),
  );
  const reset = Date.parse(week?.resetsAt ?? "");
  if (!Number.isFinite(reset)) return null;
  return reset > now ? reset : reset + (Math.floor((now - reset) / WEEK_MS) + 1) * WEEK_MS;
}

/** The accounts of one provider in the order in which threads use them. */
export function inOrder(
  accounts: ReadonlyArray<ServerProvider>,
  list: ForkAccountList,
  now: number,
): ReadonlyArray<ServerProvider> {
  const place = ({ instanceId }: ServerProvider) => {
    const index = list.instanceIds.indexOf(instanceId);
    return index === -1 ? list.instanceIds.length : index;
  };
  // An account without a reading says nothing about its week, so it comes after those that do.
  const end = (account: ServerProvider) =>
    list.order === "fixed" ? 0 : (weekEnd(account, now) ?? Number.MAX_VALUE);
  return [...accounts].sort((a, b) => end(a) - end(b) || place(a) - place(b));
}

export interface AccountChoice {
  /** The accounts of one provider, in any order. */
  readonly accounts: ReadonlyArray<ServerProvider>;
  readonly list: ForkAccountList;
  readonly marks: ForkAccountMarks;
  readonly model: string;
  readonly now: number;
}

/** The first account of the list that has room for the model. */
export const nextAccount = ({
  accounts,
  list,
  marks,
  model,
  now,
}: AccountChoice): ProviderInstanceId | undefined =>
  inOrder(accounts, list, now).find(
    (account) => accountRoom(account, model, marks[account.instanceId], now).kind === "ready",
  )?.instanceId;

/** The account that has room again first, when one of them has a time for that. */
export function firstReset({ accounts, list, marks, model, now }: AccountChoice) {
  let first: { readonly instanceId: ProviderInstanceId; readonly at: number } | undefined;
  for (const account of inOrder(accounts, list, now)) {
    const room = accountRoom(account, model, marks[account.instanceId], now);
    if (room.kind !== "usedUp" || room.until === null) continue;
    if (first === undefined || room.until < first.at) {
      first = { instanceId: account.instanceId, at: room.until };
    }
  }
  return first;
}
