/** What the clients say about an account, so that every device uses the same words. */
import type { ForkAccountOrder } from "@t3tools/contracts/fork/accounts";
import type { ForkWait } from "@t3tools/contracts/fork/waits";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { refusedUntil } from "@t3tools/shared/fork/accounts";
import * as DateTime from "effect/DateTime";

import { type EnvironmentThreadShell, threadRuntimeIsActive } from "../state/models.ts";
import { type ForkAccountPlace, type ForkAccountRow, tightestLimit } from "./accounts.ts";
import type { ForkMachine } from "./machines.ts";

/** Names a time that comes. */
type TimeWord = (iso: string) => string;

export const ACCOUNT_ORDERS: Readonly<Record<ForkAccountOrder, string>> = {
  weekEndsFirst: "Week that ends first",
  fixed: "Fixed order",
};

export const machineNames = (machines: ReadonlyArray<Pick<ForkMachine, "label">>) =>
  machines.map(({ label }) => label).join(", ");

export const isAccountOn = ({ places }: ForkAccountRow) => places.some(({ enabled }) => enabled);

/** T3 Code calls an account that it has not looked at yet "not installed", but without an error. */
const isUnchecked = ({ provider }: ForkAccountPlace) =>
  provider === undefined || (!provider.installed && provider.status === "warning");

const isSignedOutHere = ({ enabled, provider }: ForkAccountPlace) =>
  enabled && provider?.auth.status === "unauthenticated";

/** Where the account needs a new sign-in or token, or null. */
export const signedOutPlace = (row: ForkAccountRow): ForkAccountPlace | null =>
  row.places.find(isSignedOutHere) ?? (row.room.kind === "signedOut" ? row.newest : null);

export interface AccountBadge {
  readonly tone: "good" | "warning" | "bad" | "quiet";
  readonly text: string;
}

/** The state of the account in a word or two. `isFirst`: new threads start on it. */
export function accountBadge(
  row: ForkAccountRow,
  isFirst: boolean,
  time: TimeWord,
): AccountBadge | null {
  if (!isAccountOn(row)) return { tone: "quiet", text: "Off" };
  switch (row.room.kind) {
    case "ready":
      return isFirst ? { tone: "good", text: "Used now" } : null;
    case "usedUp": {
      const { until } = row.room;
      const end =
        until === null ? "" : ` until ${time(DateTime.formatIso(DateTime.makeUnsafe(until)))}`;
      return { tone: "warning", text: `Used up${end}` };
    }
    case "signedOut":
      return { tone: "bad", text: "Signed out" };
    case "unavailable":
      return isUnchecked(row.newest)
        ? { tone: "quiet", text: "Checking" }
        : { tone: "warning", text: "Not ready" };
  }
}

/** What is left in the account, for a list to pick from. */
export function accountRoomText(row: ForkAccountRow, time: TimeWord): string {
  if (row.room.kind !== "ready") return accountBadge(row, false, time)?.text ?? "";
  const limit = tightestLimit(row);
  return limit === null ? "" : `${limit.percentLeft}% left (${limit.label})`;
}

/** What the limits do not show: single models that are used up, and machines with a problem. */
export function accountNotes(
  row: ForkAccountRow,
  now: number,
  time: TimeWord,
): ReadonlyArray<string> {
  const notes: string[] = [];
  if (row.room.kind === "ready") {
    for (const [model, { until }] of Object.entries(row.mark.usedUp ?? {})) {
      if (refusedUntil(row.mark, model) <= now) continue;
      const entry = row.newest.provider?.models.find(({ slug }) => slug === model);
      notes.push(`${entry?.name ?? model} is used up until ${time(until)}`);
    }
  }
  const signedOut = row.places.filter(isSignedOutHere);
  if (signedOut.length > 0 && signedOut.length < row.places.length) {
    notes.push(`Not signed in on ${machineNames(signedOut.map(({ machine }) => machine))}`);
  }
  const notInstalled = row.places.filter(
    (place) => place.enabled && place.provider?.installed === false && !isUnchecked(place),
  );
  if (notInstalled.length > 0) {
    notes.push(`Not installed on ${machineNames(notInstalled.map(({ machine }) => machine))}`);
  }
  return notes;
}

/** Whose account it is, and which machines have it. */
export function accountSubtitle(
  { email, missingOn }: ForkAccountRow,
  machines: ReadonlyArray<ForkMachine>,
): string {
  const where =
    machines.length < 2
      ? null
      : missingOn.length === 0
        ? "On all connected machines"
        : `Not on ${machineNames(missingOn)}`;
  return [email, where].filter((text) => text !== null).join(" · ");
}

/** The machine that reads the limits again. Claude names those of a setup token only in the answer to a message. */
export function placeToCheck(row: ForkAccountRow) {
  const { machine, provider } =
    row.places.find(isSignedOutHere) ??
    (row.newest.enabled ? row.newest : (row.places.find(({ enabled }) => enabled) ?? row.newest));
  return { machine, needsMessage: provider?.usageLimits?.credentialFingerprint !== undefined };
}

/** The owner's own order after an account got another place in it, counted from 0. */
export function movedInOrder(
  rows: ReadonlyArray<ForkAccountRow>,
  { instanceId }: ForkAccountRow,
  place: number,
): ReadonlyArray<ProviderInstanceId> {
  const others = [...new Set(rows.map((row) => row.instanceId))].filter((id) => id !== instanceId);
  return [...others.slice(0, place), instanceId, ...others.slice(place)];
}

/** What goes with a removed account, or why it has to stay for now. */
export function removalText(
  { places }: ForkAccountRow,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): string {
  if (threads.length === 0) {
    return places.length > 1
      ? "It goes from all your machines, together with its token. Its conversations stay."
      : "Its token goes from this machine. Its conversations stay.";
  }
  const working = threads.filter(({ runtime }) => threadRuntimeIsActive(runtime)).length;
  const count = threads.length === 1 ? "1 thread runs" : `${threads.length} threads run`;
  const busy =
    working === 0 ? "" : `, and ${working} of them ${working === 1 ? "is" : "are"} working`;
  return `${count} on it${busy}. Move them to another account first.`;
}

/** What a thread in the list of its account does right now. */
export function accountThreadState(
  thread: EnvironmentThreadShell,
  waits: ReadonlyArray<ForkWait>,
  at: TimeWord,
): string {
  const wait = waits.find(({ threadId }) => threadId === thread.id);
  if (wait?.reason === "move") return "Moves when its turn ends";
  if (wait !== undefined) {
    return wait.goesOnAt === null ? "Waits for you" : `Continues ${at(wait.goesOnAt)}`;
  }
  if (threadRuntimeIsActive(thread.runtime)) return "Working";
  return thread.settledOverride === "settled" ? "Settled" : "";
}
