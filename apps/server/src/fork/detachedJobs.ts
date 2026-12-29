/**
 * What an agent leaves running with nohup, setsid or "&" goes on without the agent, as it does in a
 * terminal. T3 Code ends an agent with everything in its systemd scope, so such a job gets a scope
 * of its own before that. On a machine without systemd it ends with the agent, as T3 Code has it.
 */
import type { HostPressureAgent } from "@t3tools/contracts/resourceTelemetry";
import {
  type AgentControlGroups,
  AgentScope,
  type AgentScopeShape,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as AgentScopeLive from "../process/agentScope.ts";
import * as ProcessRunner from "../processRunner.ts";

const CGROUPS = "/sys/fs/cgroup";
/** For agents and servers that end without warning. Whoever ends an agent asks before. */
const LOOK_EVERY = "10 seconds";
/** systemd takes 255 characters, and T3 Code adds "t3code-" and "-01234567.scope". */
const LONGEST_NAME = 233;

/** Runs in the new scope, which lasts as long as one of the jobs. */
const PULL_IN = [
  "IFS=: read -r _ _ group </proc/self/cgroup",
  `for pid; do echo "$pid" >"${CGROUPS}$group/cgroup.procs"; done 2>/dev/null`,
].join("\n");

const unitOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A thread's id with the escaping that systemd has for the names of its units. */
const escaped = (id: string) =>
  encodeURIComponent(id)
    .replace(/[!~*'()]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`)
    .replaceAll("%3A", ":")
    .replaceAll("%", "\\x");
const unescaped = (name: string) => decodeURIComponent(name.replaceAll("\\x", "%"));

/** One entry for a thread's agent and everything it has detached. */
export function perThread(
  agents: ReadonlyArray<HostPressureAgent>,
): ReadonlyArray<HostPressureAgent> {
  const entries = new Map<unknown, HostPressureAgent>();
  for (const agent of agents) {
    const key = agent.threadId ?? agent;
    const entry = entries.get(key);
    entries.set(
      key,
      entry === undefined
        ? agent
        : {
            ...entry,
            memoryBytes: entry.memoryBytes + agent.memoryBytes,
            cpuCores:
              entry.cpuCores === null ? agent.cpuCores : entry.cpuCores + (agent.cpuCores ?? 0),
          },
    );
  }
  return [...entries.values()];
}

export const make = Effect.gen(function* () {
  const agentScope = yield* AgentScope;
  if ((yield* HostProcess.Platform) !== "linux") return agentScope;
  const fileSystem = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const agents = new Map<string, number>();
  /** The jobs of all servers of one user run in the same place. */
  const own = `job-${AgentScopeLive.ownedAgentSlice(stateDir).split(/[-.]/).at(-2)}-`;
  const ownJob = new RegExp(`^t3code-${own}(.*)-[0-9a-f]{8}\\.scope$`);

  const read = (path: string) =>
    fileSystem.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

  /** Nothing for a process that has ended. */
  const parentOf = (pid: number) =>
    read(`/proc/${pid}/stat`).pipe(
      Effect.map((stat) => {
        const [state, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return parent === undefined || state === "Z" ? undefined : Number(parent);
      }),
    );

  const jobsIn = Effect.fnUntraced(function* (scope: string, agent: number) {
    const pids = (yield* read(`${CGROUPS}${scope}/cgroup.procs`)).split("\n").filter(Boolean);
    const parents = new Map<number, number>();
    for (const pid of pids.map(Number)) {
      const parent = yield* parentOf(pid);
      if (parent !== undefined) parents.set(pid, parent);
    }
    // Once the agent has ended, its commands look just like what it had detached.
    if ((yield* parentOf(agent)) === undefined) return [];
    const jobs: Array<number> = [];
    for (const pid of parents.keys()) {
      let top = pid;
      for (let step = 0; step < parents.size && top !== agent; step++)
        top = parents.get(top) ?? top;
      if (top === agent) continue;
      // Tool servers are started by this server or its process launcher.
      if (top !== process.pid && (yield* parentOf(top)) !== process.pid) jobs.push(pid);
    }
    return jobs;
  });

  /** One agent whose jobs cannot be moved must not cost the others theirs. */
  const letGo = Effect.fnUntraced(
    function* ({ path, threadId = "" }: AgentControlGroups["scopes"][number]) {
      const agent = agents.get(unitOf(path));
      if (agent === undefined) return;
      const name = `${own}${escaped(threadId)}`;
      const moved = new Set<number>();
      // A job can start a process while it is being moved.
      for (let pass = 0; pass < 3; pass++) {
        const jobs = yield* jobsIn(path, agent);
        if (jobs.length === 0) break;
        if (jobs.some((pid) => moved.has(pid))) {
          return yield* Effect.logWarning("fork.jobs-not-detached", { path, pids: jobs });
        }
        const { command, args } = yield* agentScope.wrap({
          command: "/bin/sh",
          args: ["-c", PULL_IN, "t3-jobs", ...jobs.map(String)],
          name: name.length > LONGEST_NAME ? own : name,
          shared: true,
          survivesRestart: true,
        });
        const { code } = yield* runner.run({ command, args, timeout: "2 seconds" });
        if (code !== 0) return yield* Effect.logWarning("fork.jobs-not-detached", { path, code });
        for (const pid of jobs) moved.add(pid);
      }
      if (moved.size > 0) yield* Effect.logInfo("fork.jobs-detached", { path, pids: [...moved] });
    },
    (effect, { path }) =>
      Effect.catchCause(effect, (cause) =>
        Effect.logWarning("fork.jobs-not-detached", { path, cause }),
      ),
  );

  const look = Effect.gen(function* () {
    const groups = agents.size === 0 ? undefined : yield* agentScope.controlGroups;
    yield* Effect.forEach(groups?.scopes ?? [], letGo, {
      concurrency: "unbounded",
      discard: true,
    });
  });

  const lock = yield* Semaphore.make(1);
  let looks = 0;
  /** Sessions often end together. One look that began after all of them asked is enough. */
  const keepJobs = Effect.suspend(() => {
    const enough = looks + 1;
    return lock.withPermits(1)(
      Effect.suspend(() => {
        if (looks >= enough) return Effect.void;
        looks++;
        return Effect.uninterruptible(look);
      }),
    );
  });
  yield* keepJobs.pipe(Effect.repeat(Schedule.spaced(LOOK_EVERY)), Effect.forkScoped);

  /** With the jobs, also those from before this server started. */
  const controlGroups = Effect.gen(function* () {
    const groups = yield* agentScope.controlGroups;
    if (groups === undefined) return undefined;
    const units = yield* fileSystem
      .readDirectory(`${CGROUPS}${groups.slice}`)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const jobs = units.flatMap((unit) => {
      const name = ownJob.exec(unit)?.[1];
      if (name === undefined) return [];
      const threadId = name === "" ? undefined : unescaped(name);
      return [{ path: `${groups.slice}/${unit}`, threadId, agent: "job" }];
    });
    return { ...groups, scopes: [...groups.scopes, ...jobs] };
  });

  const killWithJobs = Effect.fnUntraced(function* (threadId: string) {
    const isKilled = yield* agentScope.kill(threadId);
    const groups = yield* controlGroups;
    const jobs = (groups?.scopes ?? []).filter(
      (scope) => scope.agent === "job" && scope.threadId === threadId,
    );
    yield* Effect.forEach(jobs, ({ path }) => agentScope.stop(unitOf(path)), { discard: true });
    return isKilled || jobs.length > 0;
  }, lock.withPermits(1));

  return {
    ...agentScope,
    hold: (unit, pid) =>
      Effect.suspend(() => {
        agents.set(unit, pid);
        return agentScope.hold(unit, pid);
      }),
    stop: (unit, options) =>
      Effect.suspend(() => {
        agents.delete(unit);
        return agentScope.stop(unit, options);
      }),
    kill: (threadId, options) =>
      options?.withJobs === true
        ? killWithJobs(threadId)
        : Effect.andThen(keepJobs, agentScope.kill(threadId)),
    controlGroups,
    keepJobs,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provideMerge(AgentScopeLive.layer),
);
