import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkPushPhone } from "@t3tools/contracts/fork/push";
import { expect, it } from "vite-plus/test";

import { type PushPlan, pushRegistrar, type PushState } from "./push.ts";

const [HOME, WORK] = [EnvironmentId.make("home"), EnvironmentId.make("work")];
const machine = (id: EnvironmentId) => ({ id, name: id, urls: [`https://${id}.example`] });
const plan = (changes: Partial<PushPlan> = {}, on = true, finished = true): PushPlan => ({
  wishes: { on, finished, timeZone: "UTC", hour12: false },
  machines: [machine(HOME), machine(WORK)],
  sessions: [
    { id: HOME, session: 1 },
    { id: WORK, session: 1 },
  ],
  ...changes,
});

it("registers once for each connection, and again after a change or a failure", async () => {
  const calls: Array<string> = [];
  const states = new Map<string, PushState>();
  let works = false;
  let round = 0;
  const follow = pushRegistrar({
    phone: {
      setMachines: async (machines) => {
        round += 1;
        calls.push(`allows ${machines.map(({ id }) => id).join("+") || "none"}`);
        return {
          deviceId: "phone",
          keys: Object.fromEntries(machines.map(({ id }) => [id, `${id}-key-${round}`])),
        };
      },
      readToken: async () => "token",
    },
    register: async (id, { key, finished }: ForkPushPhone) => {
      calls.push(`${key}${finished ? "" : " quiet"}`);
      return id === WORK && !works ? { kind: "failed", reason: "It is full." } : { kind: "on" };
    },
    report: (id, state) => states.set(id, state),
  });
  const after = async (next: PushPlan) => {
    calls.length = 0;
    await follow(next);
    return calls.splice(0);
  };

  // The first plan is old before the phone gets to it.
  void follow(plan({ machines: [] }));
  expect(await after(plan())).toEqual(["allows home+work", "home-key-1", "work-key-1"]);
  expect(states.get(WORK)).toEqual({ kind: "failed", reason: "It is full." });
  works = true;
  expect(await after(plan())).toEqual(["work-key-1"]);
  expect(await after(plan())).toEqual([]);

  const reconnected = plan({ sessions: [{ id: HOME, session: 2 }] });
  expect(await after(reconnected)).toEqual(["home-key-1"]);
  expect(await after(plan({ sessions: reconnected.sessions }, true, false))).toEqual([
    "home-key-1 quiet",
  ]);

  expect(await after(plan({}, false))).toEqual(["allows none"]);
  expect(await after(plan())).toEqual(["allows home+work", "home-key-3", "work-key-3"]);
});
