/** What "Change account" offers for some threads, and what it writes. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkThreadRule,
  ForkThreadRulePatch,
  ForkThreadsMoveInput,
  ForkThreadsMoveResult,
  ForkWhenAllUsedUp,
} from "@t3tools/contracts/fork/accounts";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { offersModel } from "@t3tools/shared/fork/accounts";
import { isRunningTask } from "@t3tools/shared/fork/backgroundTasks";

import { type EnvironmentThreadShell, threadRuntimeIsActive } from "../state/models.ts";
import type { AtomCommandResult } from "../state/runtime.ts";
import { resolveThreadActivityTimestamp } from "../state/threadSort.ts";
import { accountGroups, type ForkAccountGroup, type ForkAccountRow } from "./accounts.ts";
import type { ForkMachine } from "./machines.ts";
import { ownSettings } from "./settings.ts";
import { standInsFor } from "./standIns.ts";

export type MoveThreadsRequest =
  | { readonly type: "threads"; readonly threads: ReadonlyArray<EnvironmentThreadShell> }
  /** Also the older threads that the list does not show. */
  | { readonly type: "account"; readonly row: ForkAccountRow };

/** What can move, and where to. */
export interface MoveThreadsOffer {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** All threads of this account. */
  readonly from: ForkAccountRow | null;
  /** The connected machines of the threads. */
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly groups: ReadonlyArray<ForkAccountGroup>;
}

const lastUseOf = (thread: EnvironmentThreadShell) => resolveThreadActivityTimestamp(thread) ?? "";

/** The threads of the list that run on the account, the ones used last first. */
export function accountThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  { instanceId, places }: Pick<ForkAccountRow, "instanceId" | "places">,
): ReadonlyArray<EnvironmentThreadShell> {
  const machines = new Set(places.map(({ machine }) => machine.environmentId));
  return threads
    .filter(
      (thread) =>
        thread.modelSelection.instanceId === instanceId &&
        thread.archivedAt === null &&
        machines.has(thread.environmentId),
    )
    .sort((a, b) => lastUseOf(b).localeCompare(lastUseOf(a)));
}

export function moveThreadsOffer(input: {
  readonly request: MoveThreadsRequest;
  /** Those of the list. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly machines: ReadonlyArray<ForkMachine>;
  readonly now: number;
}): MoveThreadsOffer {
  const { request, now } = input;
  const from = request.type === "account" ? request.row : null;
  const threads =
    request.type === "account"
      ? accountThreads(input.threads, request.row)
      : // As they are by now, since a turn can start or end while the owner chooses.
        request.threads.map(
          (thread) =>
            input.threads.find(
              ({ environmentId, id }) => environmentId === thread.environmentId && id === thread.id,
            ) ?? thread,
        );
  const ids = new Set(
    from === null
      ? threads.map(({ environmentId }) => environmentId)
      : from.places.map(({ machine }) => machine.environmentId),
  );
  const machines = input.machines.filter(
    ({ environmentId, settings }) => settings !== null && ids.has(environmentId),
  );
  const settings = ownSettings(machines)?.settings;
  const all = settings === undefined ? [] : accountGroups({ machines, settings, now });
  const groups = all.flatMap((group) => {
    const rows = group.rows.filter(({ places }) =>
      places.some(({ enabled, machine }) => enabled && ids.has(machine.environmentId)),
    );
    return rows.length === 0 ? [] : [{ ...group, rows }];
  });
  return { threads, from, machines, groups };
}

export function moveThreadsTitle({ threads, from }: MoveThreadsOffer): string {
  if (from !== null) return `Move all threads of ${from.name}`;
  return threads.length === 1 ? "Account of this thread" : `Move ${threads.length} threads`;
}

/** What the owner picked so far. */
export interface MoveThreadsChoice {
  readonly accountKey: string | null;
  /** Null: every thread keeps its own. */
  readonly model: ModelSelection | null;
  readonly pinned: boolean;
  /** Null: as set for all threads. */
  readonly whenAllUsedUp: ForkWhenAllUsedUp | null;
}

/** The thread that a dialog is only about, whose own rules it shows. */
export const onlyThread = ({ threads, from }: MoveThreadsOffer) =>
  from === null && threads.length === 1 ? threads[0]! : null;

/** The choice that changes nothing. */
export function moveThreadsStart(
  offer: MoveThreadsOffer,
  rule: ForkThreadRule | undefined,
): MoveThreadsChoice {
  const instanceId = onlyThread(offer)?.modelSelection.instanceId;
  const account = offer.groups
    .flatMap(({ rows }) => rows)
    .find((row) => row.instanceId === instanceId);
  return {
    accountKey: account?.key ?? null,
    model: null,
    pinned: rule?.pinned === true,
    whenAllUsedUp: rule?.whenAllUsedUp ?? null,
  };
}

/** What a choice means for the threads. */
export function moveThreadsPlan(offer: MoveThreadsOffer, choice: MoveThreadsChoice) {
  const { threads, from, machines, groups } = offer;
  const account = groups.flatMap(({ rows }) => rows).find(({ key }) => key === choice.accountKey);
  const place = account?.places.find(({ machine }) =>
    machines.some(({ environmentId }) => environmentId === machine.environmentId),
  );
  const provider = place?.provider;
  /** The account does not have the model of one of the threads. */
  const needsModel =
    provider !== undefined &&
    threads.some(({ modelSelection }) => !offersModel(provider, modelSelection.model));
  const elsewhere =
    account === undefined
      ? []
      : threads.filter(({ modelSelection }) => modelSelection.instanceId !== account.instanceId);
  /** Otherwise only the rules of the threads change. */
  const isMove =
    account !== undefined && (choice.model !== null || from !== null || elsewhere.length > 0);
  const working = threads.filter(({ runtime }) => threadRuntimeIsActive(runtime)).length;
  const running = elsewhere.flatMap(({ pendingBackgroundTasks }) =>
    pendingBackgroundTasks
      .filter(isRunningTask)
      .map(({ description, taskId }) => description ?? taskId),
  );
  const hints: string[] = [];
  if (isMove && working > 0) {
    hints.push(
      onlyThread(offer) !== null
        ? "It is working and moves as soon as its turn ends."
        : working === 1
          ? "1 of them is working and moves as soon as its turn ends."
          : `${working} of them are working and move as soon as their turns end.`,
    );
  }
  if (isMove && running.length > 0) {
    const more = running.length > 3 ? ` and ${running.length - 3} more` : "";
    hints.push(
      `Still running in the background: ${running.slice(0, 3).join(", ")}${more}. The move ends it once your waiting time is over.`,
    );
  }
  return {
    account,
    place,
    needsModel,
    isMove,
    hints,
    canSave: isMove ? !needsModel || choice.model !== null : onlyThread(offer) !== null,
    /** For when all accounts are used up. */
    standIns: standInsFor(account?.driver, groups, machines),
  };
}

type Answer<A> = Promise<AtomCommandResult<A, unknown>>;

/** Writes the rules first, so that a thread does not leave its new account at once. */
export async function saveMoveThreads(
  offer: MoveThreadsOffer,
  choice: MoveThreadsChoice,
  rule: ForkThreadRule | undefined,
  calls: {
    readonly update: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: ForkThreadRulePatch;
    }) => Answer<void>;
    readonly move: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: ForkThreadsMoveInput;
    }) => Answer<ForkThreadsMoveResult>;
    /** Says where it failed, and whether it worked everywhere. */
    readonly writeTo: (
      machines: ReadonlyArray<ForkMachine>,
      write: (machine: ForkMachine) => Answer<unknown>,
    ) => Promise<boolean>;
  },
): Promise<{ readonly isSaved: boolean; readonly notice: string | null }> {
  const { threads, from, machines } = offer;
  const { model, pinned, whenAllUsedUp } = choice;
  const { account, isMove } = moveThreadsPlan(offer, choice);
  const idsOn = (environmentId: EnvironmentId) =>
    threads.filter((thread) => thread.environmentId === environmentId).map(({ id }) => id);
  const before = moveThreadsStart(offer, rule);
  const hasRule =
    pinned !== before.pinned ||
    JSON.stringify(whenAllUsedUp) !== JSON.stringify(before.whenAllUsedUp);
  if (
    hasRule &&
    !(await calls.writeTo(
      machines.filter(({ environmentId }) => idsOn(environmentId).length > 0),
      ({ environmentId }) =>
        calls.update({
          environmentId,
          input: { threadIds: idsOn(environmentId), pinned, whenAllUsedUp },
        }),
    ))
  ) {
    return { isSaved: false, notice: null };
  }
  if (!isMove || account === undefined) return { isSaved: true, notice: null };
  const to = {
    instanceId: account.instanceId,
    ...(model === null ? {} : { model: model.model }),
    ...(model?.options === undefined ? {} : { options: model.options }),
  };
  let left = 0;
  const isSaved = await calls.writeTo(
    machines.filter(({ environmentId }) =>
      account.places.some(({ machine }) => machine.environmentId === environmentId),
    ),
    async ({ environmentId }) => {
      const result = await calls.move({
        environmentId,
        input: {
          threadIds: idsOn(environmentId),
          ...(from === null ? {} : { from: from.instanceId }),
          to,
        },
      });
      if (result._tag === "Success") left += result.value.withoutModel.length;
      return result;
    },
  );
  return {
    isSaved,
    notice:
      left === 0
        ? null
        : `${left === 1 ? "1 thread stays where it is" : `${left} threads stay where they are`}, because ${account.name} does not have their model. Move them with another model.`,
  };
}
