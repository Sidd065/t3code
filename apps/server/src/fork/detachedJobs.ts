/**
 * What an agent leaves running with nohup, setsid or "&" goes on without the agent, as it does in a
 * terminal. T3 Code ends an agent with everything in its systemd scope, so such a job gets a scope
 * of its own before that. On a machine without systemd it ends with the agent, as T3 Code has it.
 */
import { AgentScope, type AgentScopeShape } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as AgentScopeLive from "../process/agentScope.ts";
import * as ProcessRunner from "../processRunner.ts";

const CGROUPS = "/sys/fs/cgroup";
/** For agents and servers that end without warning. Whoever ends an agent asks before. */
const LOOK_EVERY = "10 seconds";

/** Runs in the new scope, which lasts as long as one of the jobs. */
const PULL_IN = [
  "IFS=: read -r _ _ group </proc/self/cgroup",
  `for pid; do echo "$pid" >"${CGROUPS}$group/cgroup.procs"; done 2>/dev/null`,
].join("\n");

export const make = Effect.gen(function* () {
  const agentScope = yield* AgentScope;
  if ((yield* HostProcess.Platform) !== "linux") return agentScope;
  const fileSystem = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const agents = new Map<string, number>();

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

  const look = Effect.gen(function* () {
    const groups = agents.size === 0 ? undefined : yield* agentScope.controlGroups;
    let found = false;
    for (const { path } of groups?.scopes ?? []) {
      const unit = path.slice(path.lastIndexOf("/") + 1);
      const agent = agents.get(unit);
      const jobs = agent === undefined ? [] : yield* jobsIn(path, agent);
      if (jobs.length === 0) continue;
      found = true;
      const { command, args, ...scope } = yield* agentScope.wrap({
        command: "/bin/sh",
        args: ["-c", PULL_IN, "t3-jobs", ...jobs.map(String)],
        name: "job",
        shared: true,
        survivesRestart: true,
      });
      yield* runner.run({ command, args, timeout: "2 seconds" });
      yield* Effect.logInfo("fork.jobs-detached", { agent: unit, unit: scope.unit, pids: jobs });
    }
    return found;
  });

  const lock = yield* Semaphore.make(1);
  const keepJobs = look.pipe(
    // A job can start a process while it is being moved.
    Effect.repeat({ while: (found) => found, times: 2 }),
    lock.withPermits(1),
    Effect.asVoid,
    Effect.catchCause((cause) => Effect.logWarning("fork.jobs-not-detached", { cause })),
  );
  yield* keepJobs.pipe(Effect.repeat(Schedule.spaced(LOOK_EVERY)), Effect.forkScoped);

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
    kill: (threadId) => Effect.andThen(keepJobs, agentScope.kill(threadId)),
    keepJobs,
  } satisfies AgentScopeShape;
});

export const layer = Layer.effect(AgentScope, make).pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provideMerge(AgentScopeLive.layer),
);
