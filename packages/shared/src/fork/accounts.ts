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
  type ForkWhenAllUsedUp,
} from "@t3tools/contracts/fork/accounts";
import type { ForkSettings } from "@t3tools/contracts/fork/settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
  /** Switched off, not installed, or without the model that another account has. */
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

/** When the provider last named the account's limits, or 0. */
export const readAt = (limits: ServerProvider["usageLimits"]): number =>
  limits?.windows.length ? Date.parse(limits.checkedAt) : 0;

function isSignedOut(
  account: ServerProvider,
  mark: ForkAccountMark | undefined,
  now: number,
): boolean {
  if (account.auth.status === "unauthenticated") return true;
  const refused = mark?.signedOut;
  if (refused === undefined) return false;
  // Without a name for the refused sign-in, the account gets a new try each hour.
  if (refused.credential === undefined) return now < Date.parse(refused.at) + HOUR_MS;
  // Another sign-in has not been tried yet, and a later reading shows that this one works again.
  return (
    refused.credential === account.usageLimits?.credentialFingerprint &&
    readAt(account.usageLimits) <= Date.parse(refused.at)
  );
}

/** When the model has room again after a refusal. A mark that ends as it begins says that it works again. */
export function refusedUntil(mark: ForkAccountMark | undefined, model: string): number {
  const refusal = mark?.usedUp?.[model];
  return refusal === undefined || refusal.until === refusal.at ? 0 : Date.parse(refusal.until);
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
  if (isSignedOut(account, mark, now)) return { kind: "signedOut" };
  const reported = limitedUntil(account, model, now);
  const refused = model === null ? 0 : refusedUntil(mark, model);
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

/** The next weekly reset after `now`. The known one can be from an earlier week. */
export const nextWeekEnd = (reset: number, now: number): number =>
  reset > now ? reset : reset + (Math.floor((now - reset) / WEEK_MS) + 1) * WEEK_MS;

/** When the account's week ends. */
function weekEnd(account: ServerProvider, now: number): number | null {
  const week = account.usageLimits?.windows.find(
    (window) =>
      window.kind === "weekly" && window.modelIds === undefined && windowLimitsModel(window, null),
  );
  const reset = Date.parse(week?.resetsAt ?? "");
  return Number.isFinite(reset) ? nextWeekEnd(reset, now) : null;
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

/** What decides which account a thread uses. */
export interface AccountChoice {
  /** The accounts that the thread may use, of every provider. */
  readonly accounts: ReadonlyArray<ServerProvider>;
  readonly lists: ForkSettings["accounts"];
  readonly marks: ForkAccountMarks;
  readonly now: number;
}

type Driver = ProviderDriverKind | undefined;

const listOf = ({ lists }: AccountChoice, driver: Driver) =>
  (driver === undefined ? undefined : lists[driver]) ?? DEFAULT_ACCOUNT_LIST;

/** The provider's accounts for a model, in the order in which threads use them. */
function accountsFor(choice: AccountChoice, driver: Driver, model: string) {
  const all = choice.accounts.filter((account) => account.driver === driver);
  const offering = all.filter((account) => offersModel(account, model));
  // A thread can stay on a model that no account lists any more, and that can still work.
  return inOrder(offering.length === 0 ? all : offering, listOf(choice, driver), choice.now);
}

const roomOf = ({ marks, now }: AccountChoice, account: ServerProvider, model: string) =>
  accountRoom(account, model, marks[account.instanceId], now);

/** Whether the picked account can take a turn now. Undefined: the thread may not use it. */
export function roomFor(
  choice: AccountChoice,
  { instanceId, model }: ModelSelection,
): AccountRoom | undefined {
  const account = choice.accounts.find((candidate) => candidate.instanceId === instanceId);
  if (account === undefined) return undefined;
  return accountsFor(choice, account.driver, model).includes(account)
    ? roomOf(choice, account, model)
    : { kind: "unavailable" };
}

const nextAccount = (choice: AccountChoice, driver: Driver, model: string) =>
  accountsFor(choice, driver, model).find(
    (account) => roomOf(choice, account, model).kind === "ready",
  )?.instanceId;

/** What has room now: the provider's next account, or what stands in when all are used up. */
export function whatHasRoom(
  choice: AccountChoice,
  driver: Driver,
  selection: ModelSelection,
  whenAllUsedUp: ForkWhenAllUsedUp = listOf(choice, driver).whenAllUsedUp,
): ModelSelection | null {
  const next = nextAccount(choice, driver, selection.model);
  if (next !== undefined) return { ...selection, instanceId: next };
  if (whenAllUsedUp.type !== "goOn") return null;
  const { driver: other, ...standIn } = whenAllUsedUp.standIn;
  const instanceId = nextAccount(choice, other, standIn.model);
  return instanceId === undefined ? null : { ...standIn, instanceId };
}

/** The account that has room again first, when one of them has a time for that. */
export function firstReset(choice: AccountChoice, driver: Driver, model: string) {
  let first: { readonly instanceId: ProviderInstanceId; readonly at: number } | undefined;
  for (const account of accountsFor(choice, driver, model)) {
    const room = roomOf(choice, account, model);
    if (room.kind !== "usedUp" || room.until === null) continue;
    if (first === undefined || room.until < first.at) {
      first = { instanceId: account.instanceId, at: room.until };
    }
  }
  return first;
}

/** Where a new thread starts when its account was not picked by hand. */
export function selectionForNewThread(
  choice: AccountChoice,
  selection: ModelSelection,
  whenAllUsedUp?: ForkWhenAllUsedUp,
): ModelSelection {
  const driver = choice.accounts.find(
    ({ instanceId }) => instanceId === selection.instanceId,
  )?.driver;
  if (driver === undefined) return selection;
  const first = whatHasRoom(choice, driver, selection, whenAllUsedUp);
  if (first !== null) return first;
  const instanceId = firstReset(choice, driver, selection.model)?.instanceId;
  return instanceId === undefined ? selection : { ...selection, instanceId };
}
