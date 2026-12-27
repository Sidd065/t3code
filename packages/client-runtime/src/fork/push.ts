/**
 * Keeps a phone registered for notifications on all of its machines. A machine can lose the phone,
 * for example with a new sign-in, so the phone registers again with each new connection.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkPushPhone } from "@t3tools/contracts/fork/push";
import { FORK_WS_METHODS } from "@t3tools/contracts/fork/rpc";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { connectionRoutes, routeHttpBaseUrl, routeKeepsItsHost } from "../connection/routes.ts";
import type { EnvironmentCatalogState } from "../state/connections.ts";
import {
  atomCommandFailureMessage,
  createEnvironmentRpcCommand,
  environmentSessionGenerationAtom,
  runAtomCommand,
} from "../state/runtime.ts";
import { sameData } from "../state/sameData.ts";

export interface PushMachine {
  readonly id: EnvironmentId;
  readonly name: string;
  /** Where its server takes the phone's answers, the best address first. */
  readonly urls: ReadonlyArray<string>;
}

/** What each app does in its own native code. */
export interface PushPhone {
  /** Only these machines may send from now on. Answers with the phone's id and a key for each. */
  readonly setMachines: (machines: ReadonlyArray<PushMachine>) => Promise<{
    readonly deviceId: string;
    readonly keys: Readonly<Record<string, string>>;
  }>;
  /** Where Firebase delivers right now. */
  readonly readToken: () => Promise<string>;
}

export interface PushWishes extends Pick<ForkPushPhone, "finished" | "timeZone" | "hour12"> {
  /** False while the phone's system lets the app show nothing. */
  readonly on: boolean;
}

export type PushState =
  | { readonly kind: "on" }
  /** The machine has no Firebase key, so it cannot send. */
  | { readonly kind: "noKey" }
  | { readonly kind: "failed"; readonly reason: string };

export interface PushPlan {
  readonly wishes: PushWishes;
  readonly machines: ReadonlyArray<PushMachine>;
  /** The connected machines. The number changes with each new connection. */
  readonly sessions: ReadonlyArray<{ readonly id: EnvironmentId; readonly session: number }>;
}

/** Follows the newest plan. The promise ends when every machine of it has answered. */
export function pushRegistrar(options: {
  readonly phone: PushPhone;
  readonly register: (id: EnvironmentId, input: ForkPushPhone) => Promise<PushState>;
  readonly report: (id: EnvironmentId, state: PushState) => void;
}): (plan: PushPlan) => Promise<void> {
  const { phone, register, report } = options;
  const registered = new Map<EnvironmentId, { session: number; input: ForkPushPhone }>();
  let known: Awaited<ReturnType<PushPhone["setMachines"]>> | null = null;
  let machines: PushPlan["machines"] = [];

  const follow = async ({ wishes, sessions, ...plan }: PushPlan) => {
    const { on, ...settings } = wishes;
    const allowed = on ? plan.machines : [];
    if (known === null || !sameData(machines, allowed)) {
      known = await phone.setMachines(allowed);
      machines = allowed;
    }
    if (!on || sessions.length === 0) return;
    const { deviceId, keys } = known;
    const token = await phone.readToken();
    await Promise.all(
      sessions.map(async ({ id, session }) => {
        const key = keys[id];
        if (key === undefined) return;
        const input = { deviceId, token, key, ...settings };
        const before = registered.get(id);
        if (before?.session === session && sameData(before.input, input)) return;
        registered.set(id, { session, input });
        const state = await register(id, input);
        if (state.kind === "failed") registered.delete(id);
        report(id, state);
      }),
    );
  };

  // One at a time, because the phone's keys must be the ones that the machines get.
  let last = Promise.resolve();
  let newest: PushPlan | null = null;
  return (plan) => {
    newest = plan;
    last = last.then(async () => {
      if (plan !== newest) return;
      try {
        await follow(plan);
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        for (const { id } of plan.sessions) report(id, { kind: "failed", reason });
      }
    });
    return last;
  };
}

/** Addresses that reach the machine from everywhere come first. The others help at home. */
function answerUrls(entry: ConnectionCatalogEntry): ReadonlyArray<string> {
  const routes = connectionRoutes(entry);
  const ordered = [
    ...routes.filter(routeKeepsItsHost),
    ...routes.filter((route) => !routeKeepsItsHost(route)),
  ];
  return [...new Set(ordered.map(routeHttpBaseUrl).filter((url) => url !== null))];
}

export function createForkPush<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  sources: {
    readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
    readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
    readonly hasForkAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  },
) {
  const registerCommand = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:fork:push:register",
    tag: FORK_WS_METHODS.pushRegister,
  });

  /** Null until the app has read its machines, because none would mean to sign off everywhere. */
  const machinesAtom = Atom.make((get): ReadonlyArray<PushMachine> | null => {
    const { isReady, entries } = get(sources.catalogValueAtom);
    if (!isReady) return null;
    return [...entries].flatMap(([id, entry]) =>
      entry.enabled ? [{ id, name: entry.target.label, urls: answerUrls(entry) }] : [],
    );
  }).pipe(Atom.withEquality(sameData), Atom.withLabel("fork:push:machines"));

  const sessionsAtom = Atom.make((get): PushPlan["sessions"] =>
    [...get(sources.presentationsAtom)].flatMap(([id, { connection }]) =>
      connection.phase === "connected" && get(sources.hasForkAtom(id))
        ? [{ id, session: get(environmentSessionGenerationAtom(runtime, id)) }]
        : [],
    ),
  ).pipe(Atom.withEquality(sameData), Atom.withLabel("fork:push:sessions"));

  const statesAtom = Atom.make<ReadonlyMap<EnvironmentId, PushState>>(new Map()).pipe(
    Atom.keepAlive,
    Atom.withLabel("fork:push:states"),
  );

  return {
    /** The connected machines that know notifications. */
    sessionsAtom,
    /** How the last registration on each machine went. */
    statesAtom,
    /** `wishesAtom` is null as long as the phone has not read them. */
    keepRegistered: (
      registry: AtomRegistry.AtomRegistry,
      phone: PushPhone,
      wishesAtom: Atom.Atom<PushWishes | null>,
    ) => {
      const planAtom = Atom.make((get): PushPlan | null => {
        const wishes = get(wishesAtom);
        const machines = get(machinesAtom);
        if (wishes === null || machines === null) return null;
        return { wishes, machines, sessions: get(sessionsAtom) };
      }).pipe(Atom.withEquality(sameData), Atom.withLabel("fork:push:plan"));
      const follow = pushRegistrar({
        phone,
        register: async (environmentId, input) => {
          const target = { environmentId, input };
          const options = { reportFailure: false };
          const result = await runAtomCommand(registry, registerCommand, target, options);
          if (result._tag === "Success") return { kind: result.value.ready ? "on" : "noKey" };
          return { kind: "failed", reason: atomCommandFailureMessage(result) };
        },
        report: (id, state) =>
          registry.update(statesAtom, (states) => new Map(states).set(id, state)),
      });
      const followNow = () => {
        const plan = registry.get(planAtom);
        if (plan !== null) void follow(plan);
      };
      return {
        /** Tries again where it failed. */
        refresh: followNow,
        stop: registry.subscribe(planAtom, followNow, { immediate: true }),
      };
    },
  };
}
