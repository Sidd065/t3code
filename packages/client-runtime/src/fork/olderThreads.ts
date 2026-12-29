/**
 * T3 Code's thread list has only the newest of the settled threads. These atoms read others into
 * it, for as long as they are in use.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { parseScopedThreadKey } from "../environment/scoped.ts";
import type { createOlderSettledThreadAtoms } from "../state/olderSettledThreads.ts";
import type { EnvironmentShellState } from "../state/shell.ts";
import type { createThreadFamilyAtoms } from "../state/threadFamilies.ts";

type ThreadFamilies = ReturnType<typeof createThreadFamilyAtoms>;
type OlderSettledThreads = ReturnType<typeof createOlderSettledThreadAtoms>;

export interface NamedThreadSources {
  readonly shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<Pick<EnvironmentShellState, "snapshot">>;
  readonly threadFamilies: Pick<ThreadFamilies, "mountAtom">;
}

/** Has these threads in the list, wherever it lacks them. */
export function createNamedThreadsAtom(
  threadKeysAtom: Atom.Atom<ReadonlyArray<string>>,
  { shellStateAtom, threadFamilies }: NamedThreadSources,
) {
  const leftOutAtom = Atom.family((threadKey: string) => {
    const thread = parseScopedThreadKey(threadKey);
    return Atom.make((get) => {
      if (thread === null) return null;
      const snapshot = Option.getOrNull(get(shellStateAtom(thread.environmentId)).snapshot);
      const isListed = snapshot?.threads.some(({ id }) => id === thread.threadId) ?? true;
      return isListed ? null : thread;
    }).pipe(Atom.withLabel(`fork:left-out-thread:${threadKey}`));
  });
  return Atom.make((get) => {
    for (const threadKey of get(threadKeysAtom)) {
      const thread = get(leftOutAtom(threadKey));
      if (thread !== null) get(threadFamilies.mountAtom(thread.environmentId, thread.threadId));
    }
  }).pipe(Atom.withLabel("fork:named-threads"));
}

/** More pages than there are. The reading ends with the first one that is not full. */
const ALL_PAGES = 1_000;

/** Has all threads of all machines in the list. */
export function createAllThreadsAtom({
  presentationsAtom,
  threadFamilies,
  olderSettledThreads,
}: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, unknown>>;
  readonly threadFamilies: Pick<ThreadFamilies, "mountRows">;
  readonly olderSettledThreads: Pick<
    OlderSettledThreads,
    "pageRowsAtom" | "rowsKey" | "autoRetryPagesAtom"
  >;
}) {
  const machineAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const scope = { environmentId, projectIds: null };
      const key = olderSettledThreads.rowsKey(scope, ALL_PAGES);
      const rows = olderSettledThreads.pageRowsAtom(scope, ALL_PAGES);
      get.addFinalizer(threadFamilies.mountRows(get.registry, environmentId, key, rows));

      // Accounts has no shelf retry button.
      get.mount(olderSettledThreads.autoRetryPagesAtom(scope, ALL_PAGES));
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`fork:all-threads:${environmentId}`)),
  );
  return Atom.make((get) => {
    for (const environmentId of get(presentationsAtom).keys()) get(machineAtom(environmentId));
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel("fork:all-threads"));
}
