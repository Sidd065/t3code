import type { ForkThreadRule } from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  type AccountChoice,
  firstReset,
  roomFor,
  whatHasRoom,
} from "@t3tools/shared/fork/accounts";

/** The provider's clock and this one differ a little, and a limit opens a little late. */
const AFTER_RESET_MS = 30_000;

export interface GoOnInput extends AccountChoice {
  /** The account and model that stopped the thread. */
  readonly failed: ModelSelection;
  readonly failedAt: number;
  /** The provider of that account, also when the account is gone from the settings. */
  readonly driver: ProviderDriverKind | undefined;
  /** How long to wait before that account gets another try, when it seems to have room. */
  readonly pause: number;
  /** What the thread is set to now. The owner can have picked something else since. */
  readonly picked: ModelSelection;
  readonly rule: ForkThreadRule | undefined;
  /** From when on the thread leaves its account by itself. Null: only when the owner says so. */
  readonly leavesAt: number | null;
}

export interface GoOnPlan {
  /** When the thread goes on by itself. Null waits for the owner. */
  readonly at: number | null;
  readonly selection: ModelSelection | null;
  /** When the thread's own account has room again. */
  readonly freeAt: number | null;
  /** What the thread could go on with right now. */
  readonly takeOver: ModelSelection | null;
}

/** How a thread goes on whose account refused a turn or its sign-in. */
export function goOnPlan(input: GoOnInput): GoOnPlan {
  const { now, picked, failed } = input;
  const own = roomFor(input, picked);
  if (own?.kind === "ready") {
    const same = picked.instanceId === failed.instanceId && picked.model === failed.model;
    // The same account only has room because its limit or its sign-in changed since.
    const at = same ? Math.max(now, input.failedAt + input.pause) : input.leavesAt;
    return { at, selection: picked, freeAt: null, takeOver: picked };
  }

  const freeAt = own?.kind === "usedUp" ? own.until : null;
  const back = freeAt === null ? null : freeAt + AFTER_RESET_MS;
  const driver =
    input.accounts.find(({ instanceId }) => instanceId === picked.instanceId)?.driver ??
    input.driver;

  const pinned = input.rule?.pinned === true;
  const next = pinned ? null : whatHasRoom(input, driver, picked, input.rule?.whenAllUsedUp);
  const stays = { at: back, selection: back === null ? null : picked, freeAt, takeOver: next };
  if (pinned || input.leavesAt === null) return stays;
  if (next !== null) {
    const at = Math.max(input.leavesAt, now);
    return back !== null && back <= at ? stays : { at, selection: next, freeAt, takeOver: next };
  }
  const first = firstReset(input, driver, picked.model);
  if (first === undefined) return stays;
  const at = Math.max(input.leavesAt, first.at + AFTER_RESET_MS);
  return back !== null && back <= at
    ? stays
    : { at, selection: { ...picked, instanceId: first.instanceId }, freeAt, takeOver: null };
}
