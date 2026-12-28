/** Reads from the stored runs of a thread what stopped it, and how often in a row. */
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { accountRoom } from "@t3tools/shared/fork/accounts";
import { latestRootProviderFailure, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

import { type FailureKind, failureKind, UNCLEAR_TRIES } from "./failureKind.ts";
import { isOwnContinuation } from "./ownContinuation.ts";

const MINUTE_MS = 60_000;
/** T3 Code ends a turn after ten minutes of retries, so a longer one did some work before that. */
const RETRIED_MS = 12 * MINUTE_MS;
/** An account without room, or with a wrong sign-in, refuses a turn within seconds. */
const REFUSED_MS = MINUTE_MS;
/** So many refusals in a row can be a busy moment of an account that reports room. */
const BUSY_TRIES = 2;

/** "busy" is a refusal that names no reset, by an account that reports room. */
export type StopKind = FailureKind | "busy";

export interface Stop {
  readonly run: OrchestrationV2Run;
  readonly at: number;
  readonly kind: StopKind;
  readonly resetAt: number | null;
}

/** What ran in the thread, the latest first. */
export const executedRuns = (runs: ReadonlyArray<OrchestrationV2Run>) =>
  runs
    .filter(({ status, startedAt }) =>
      status === "cancelled" ? startedAt !== null : status !== "queued",
    )
    .sort((a, b) => (runRanAfter(a, b) ? -1 : 1));

/** The account has to change, or its limit or its sign-in. */
const isRefusal = (kind: StopKind) => kind === "usedUp" || kind === "signedOut";

/** One account of Pi holds several services, and a refused key says nothing about the others. */
const hasServices = (account: ServerProvider | undefined) =>
  account?.models.some(({ subProvider }) => subProvider !== undefined) === true;

function kindOf(
  failure: OrchestrationV2ProviderFailure,
  run: OrchestrationV2Run,
  resetAt: number | null,
  account: ServerProvider | undefined,
  now: number,
): StopKind {
  const kind = failureKind(failure);
  if (kind === "signedOut" && hasServices(account)) return "unclear";
  if (kind !== "usedUp" || resetAt !== null || account === undefined) return kind;
  const room = accountRoom(account, run.modelSelection.model, undefined, now);
  return room.kind === "ready" ? "busy" : kind;
}

function stopOf(
  run: OrchestrationV2Run,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  account: ServerProvider | undefined,
  now: number,
): Stop | null {
  const failure = latestRootProviderFailure(run, items);
  if (failure === null || run.completedAt === null) return null;
  const at = DateTime.toEpochMillis(run.completedAt);
  const reset = Date.parse(failure.resetAt ?? "");
  const resetAt = reset > at ? reset : null;
  return { run, at, resetAt, kind: kindOf(failure, run, resetAt, account, now) };
}

/** Whether the agent got some work done before it stopped. */
export function workedBefore({ run, at, kind }: Stop): boolean {
  const startedAt = DateTime.toEpochMillis(run.startedAt ?? run.requestedAt);
  return at - startedAt > (isRefusal(kind) ? REFUSED_MS : RETRIED_MS);
}

/** The latest stops, back to the last work that got done or to one with another remedy. */
export function stopsInARow(
  executed: ReadonlyArray<OrchestrationV2Run>,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  account: ServerProvider | undefined,
  now: number,
): ReadonlyArray<Stop> {
  const row: Array<Stop> = [];
  for (const run of executed) {
    if (run.providerInstanceId !== executed[0]?.providerInstanceId) break;
    const stop = stopOf(run, items, account, now);
    if (stop === null) break;
    const latest = row[0] ?? stop;
    if (isRefusal(latest.kind) ? stop.kind !== latest.kind : isRefusal(stop.kind)) break;
    row.push(stop);
    if (workedBefore(stop)) break;
    // A message of the owner is a new start after an error, but it gives an account no more room.
    if (!isRefusal(stop.kind) && !isOwnContinuation(run)) break;
  }
  return row;
}

/** What helps after so many stops. Null: only a person. */
export function whatHelps(row: ReadonlyArray<Stop>): Exclude<StopKind, "permanent"> | null {
  const kind = row[0]?.kind;
  if (kind === undefined || kind === "permanent") return null;
  const times = row.filter((stop) => stop.kind === kind).length;
  if (kind === "busy" && times > BUSY_TRIES) return "usedUp";
  return kind === "unclear" && times > UNCLEAR_TRIES ? null : kind;
}
