/** Connects an app's unsent messages and notes to the machines that keep them. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { FORK_WS_METHODS } from "@t3tools/contracts/fork/rpc";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey } from "../environment/scoped.ts";
import { subscribeDynamicWithInput } from "../rpc/client.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
  runAtomCommand,
} from "../state/runtime.ts";
import { createNamedThreadsAtom, type NamedThreadSources } from "./olderThreads.ts";
import { createTextSync, type TextStorage, type UnsentMessages } from "./textSync.ts";

const ATTACHED = "\uFFFC";

/** Pictures and other attached things stay on the device where they were added. */
function travellingText(prompt: string): string {
  const text = replaceComposerContextReferences(prompt, () => ATTACHED)
    .replace(/^(?:\uFFFC ?)+\n/gm, "")
    .replace(/\uFFFC ?/g, "");
  return text.trim() === "" ? "" : text;
}

/** How an unsent message starts, for a list of threads. Empty when things are only attached. */
export const unsentLine = (prompt: string) =>
  travellingText(prompt)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

/** The text of another device with what is attached here, so that `travellingText` gives it back. */
function withAttached(prompt: string, text: string): string {
  const attached = collectComposerContextReferences(prompt)
    .map(({ source }) => source)
    .join(" ");
  if (attached === "") return text;
  return `${attached}${text === "" ? " " : "\n"}${text}`;
}

export function createForkTexts<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  registry: AtomRegistry.AtomRegistry,
  sources: {
    readonly presentationsAtom: Atom.Atom<
      ReadonlyMap<EnvironmentId, { readonly connection: { readonly phase: string } }>
    >;
    readonly hasForkAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  } & NamedThreadSources,
  messages: UnsentMessages,
) {
  const notesAtom = Atom.make<ReadonlyMap<string, string>>(new Map()).pipe(
    Atom.keepAlive,
    Atom.withLabel("fork:notes"),
  );
  const noteAtom = Atom.family((threadKey: string) =>
    Atom.make((get) => get(notesAtom).get(threadKey) ?? "").pipe(
      Atom.withLabel(`fork:note:${threadKey}`),
    ),
  );
  const unsentThreadsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel("fork:unsent-threads"),
  );
  /** They stand on top of a list, even where T3 Code settled them long ago. */
  const listedAtom = createNamedThreadsAtom(unsentThreadsAtom, sources);
  const heardAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`fork:heard-texts:${environmentId}`)),
  );
  const writeText = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:texts:write",
    tag: FORK_WS_METHODS.textsWrite,
  });

  const seen = new Set<EnvironmentId>();
  const connected = new Set<EnvironmentId>();
  const sync = createTextSync({
    unsent: {
      ...messages,
      read: (thread) => travellingText(messages.read(thread)),
      show: (thread, text) => messages.show(thread, withAttached(messages.read(thread), text)),
    },
    write: async (environmentId, input) => {
      if (!registry.get(sources.hasForkAtom(environmentId))) return null;
      const target = { environmentId, input };
      const result = await runAtomCommand(registry, writeText, target, { reportFailure: false });
      return result._tag === "Success" ? result.value : null;
    },
    isRemoved: (environmentId) =>
      seen.has(environmentId) && !registry.get(sources.presentationsAtom).has(environmentId),
    onNotes: (notes) => registry.set(notesAtom, notes),
  });

  /** A new one comes first. The others keep their places while something is typed in them. */
  const orderUnsent = () => {
    const before = registry.get(unsentThreadsAtom);
    const threads = new Map(messages.threads().map((thread) => [scopedThreadKey(thread), thread]));
    const stay = before.filter((key) => threads.delete(key));
    const added = [...threads.values()]
      .sort((left, right) => sync.unsentAt(right) - sync.unsentAt(left))
      .map(scopedThreadKey);
    if (added.length > 0 || stay.length < before.length) {
      registry.set(unsentThreadsAtom, [...added, ...stay]);
    }
  };

  const feed = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:fork:texts",
    subscribe: (_input: {}, environmentId) =>
      subscribeDynamicWithInput(FORK_WS_METHODS.textsSubscribe, () =>
        Effect.sync(() => ({ since: sync.since(environmentId) })),
      ).pipe(
        Stream.map(([, texts]) => {
          sync.heard(environmentId, texts);
          orderUnsent();
          registry.set(heardAtom(environmentId), true);
        }),
      ),
  });
  const feedsAtom = Atom.make((get) => {
    for (const environmentId of get(sources.presentationsAtom).keys()) {
      if (get(sources.hasForkAtom(environmentId))) get(feed({ environmentId, input: {} }));
    }
  }).pipe(Atom.withLabel("fork:texts"));

  return {
    /** The note of a thread by its scoped key, or an empty text. */
    noteAtom,
    /** The scoped keys of the threads in which something waits to be sent. */
    unsentThreadsAtom,
    /** Whether a machine has told on this connection what other devices did to its texts. */
    heardAtom,
    setNote: sync.setNote,
    /** The threads whose unsent message goes out by itself, for as long as it waits for that. */
    setHeld: sync.setHeld,
    /** For the moment before the app can be gone. */
    flush: sync.flush,
    start: (storage: TextStorage) => {
      const stops = [
        sync.start(storage),
        messages.subscribe(orderUnsent),
        registry.mount(feedsAtom),
        registry.mount(listedAtom),
        registry.subscribe(
          sources.presentationsAtom,
          (machines) => {
            for (const environmentId of seen) {
              if (!machines.has(environmentId)) sync.forget(environmentId);
            }
            for (const [environmentId, { connection }] of machines) {
              seen.add(environmentId);
              if (connection.phase === "connected") connected.add(environmentId);
              else if (connected.delete(environmentId)) {
                registry.set(heardAtom(environmentId), false);
              }
            }
          },
          { immediate: true },
        ),
      ];
      orderUnsent();
      return () => stops.forEach((stop) => stop());
    },
  };
}
