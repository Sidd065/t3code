import type { ForkAccountMarks, ForkThreadRule } from "@t3tools/contracts/fork/accounts";
import type { ForkSettings } from "@t3tools/contracts/fork/settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  accountRoom,
  DEFAULT_ACCOUNT_LIST,
  firstReset,
  nextAccount,
} from "@t3tools/shared/fork/accounts";

/** The provider's clock and this one differ a little, and a limit opens a little late. */
const AFTER_RESET_MS = 30_000;

export interface GoOnInput {
  readonly now: number;
  /** The account and model that stopped the thread. */
  readonly failed: ModelSelection;
  readonly failedAt: number;
  /** The provider of that account, also when the account is gone from the settings. */
  readonly driver: ProviderDriverKind | undefined;
  /** How long to wait before that account gets another try, when it seems to have room. */
  readonly pause: number;
  /** What the thread is set to now. The owner can have picked something else since. */
  readonly picked: ModelSelection;
  /** The accounts that this thread may use, of every provider. */
  readonly accounts: ReadonlyArray<ServerProvider>;
  readonly lists: ForkSettings["accounts"];
  readonly marks: ForkAccountMarks;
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
  const { now, picked, failed, accounts, marks } = input;
  const account = accounts.find((candidate) => candidate.instanceId === picked.instanceId);
  const own =
    account === undefined
      ? undefined
      : accountRoom(account, picked.model, marks[account.instanceId], now);
  if (own?.kind === "ready") {
    const same = picked.instanceId === failed.instanceId && picked.model === failed.model;
    // The same account only has room because its limit or its sign-in changed since.
    const at = same ? Math.max(now, input.failedAt + input.pause) : input.leavesAt;
    return { at, selection: picked, freeAt: null, takeOver: picked };
  }

  const freeAt = own?.kind === "usedUp" ? own.until : null;
  const back = freeAt === null ? null : freeAt + AFTER_RESET_MS;
  const driver = account?.driver ?? input.driver;
  const listOf = (kind: ProviderDriverKind | undefined) =>
    (kind === undefined ? undefined : input.lists[kind]) ?? DEFAULT_ACCOUNT_LIST;
  const choice = {
    accounts: accounts.filter((candidate) => candidate.driver === driver),
    list: listOf(driver),
    marks,
    model: picked.model,
    now,
  };
  const takeOver = (): ModelSelection | null => {
    const next = nextAccount(choice);
    if (next !== undefined) return { ...picked, instanceId: next };
    const way = input.rule?.whenAllUsedUp ?? choice.list.whenAllUsedUp;
    if (way.type !== "goOn") return null;
    const { standIn } = way;
    const instanceId = nextAccount({
      accounts: accounts.filter((candidate) => candidate.driver === standIn.driver),
      list: listOf(standIn.driver),
      marks,
      model: standIn.model,
      now,
    });
    return instanceId === undefined
      ? null
      : {
          instanceId,
          model: standIn.model,
          ...(standIn.options === undefined ? {} : { options: standIn.options }),
        };
  };

  const pinned = input.rule?.pinned === true;
  const next = pinned ? null : takeOver();
  const stays = { at: back, selection: back === null ? null : picked, freeAt, takeOver: next };
  if (pinned || input.leavesAt === null) return stays;
  if (next !== null) {
    const at = Math.max(input.leavesAt, now);
    return back !== null && back <= at ? stays : { at, selection: next, freeAt, takeOver: next };
  }
  const first = firstReset(choice);
  if (first === undefined) return stays;
  const at = Math.max(input.leavesAt, first.at + AFTER_RESET_MS);
  return back !== null && back <= at
    ? stays
    : { at, selection: { ...picked, instanceId: first.instanceId }, freeAt, takeOver: null };
}
