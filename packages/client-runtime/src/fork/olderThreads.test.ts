import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { scopedThreadKey } from "../environment/scoped.ts";
import { createNamedThreadsAtom } from "./olderThreads.ts";

const environmentId = EnvironmentId.make("machine");
const keyOf = (id: string) => scopedThreadKey({ environmentId, threadId: ThreadId.make(id) });
const listWith = (...ids: ReadonlyArray<string>) => ({
  snapshot: Option.some({
    threads: ids.map((id) => ({ id: ThreadId.make(id) })),
  } as unknown as OrchestrationV2ShellSnapshot),
});

it("reads a thread only for as long as it is named and the list lacks it", () => {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => undefined;
    },
  });
  const list = Atom.make(listWith("recent"));
  const named = Atom.make<ReadonlyArray<string>>([keyOf("recent"), keyOf("old")]);
  const read: string[] = [];
  const mountAtom = Atom.family((id: string) =>
    Atom.make((get) => {
      read.push(id);
      get.addFinalizer(() => read.splice(read.indexOf(id), 1));
      return null;
    }).pipe(Atom.setIdleTTL(0)),
  );
  registry.mount(
    createNamedThreadsAtom(named, {
      shellStateAtom: () => list,
      threadFamilies: { mountAtom: (_environmentId, id) => mountAtom(id) },
    }),
  );
  /** What is read once the registry has dropped what nobody uses any more. */
  const readNow = () => {
    while (tasks.length > 0) tasks.shift()!();
    return read;
  };
  expect(readNow()).toEqual(["old"]);

  registry.set(named, [keyOf("older"), keyOf("old")]);
  expect(readNow()).toEqual(["old", "older"]);

  registry.set(list, listWith("recent", "old"));
  expect(readNow()).toEqual(["older"]);

  registry.set(named, []);
  expect(readNow()).toEqual([]);
  registry.dispose();
});
