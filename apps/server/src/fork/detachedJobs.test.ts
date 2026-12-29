import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { make, perThread } from "./detachedJobs.ts";

const USER_MANAGER = 7;
const LAUNCHER = 20;
/** The first agent. The second is 200, and so on, and the processes of each have its hundreds. */
const AGENT = 100;
const unitOf = (pid: number) => `t3code-claude-0000000${Math.floor(pid / 100)}.scope`;

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "fork-jobs-" }).pipe(
  Layer.provide(NodeServices.layer),
);

/** Processes with their parents, one agent per thread, and the scopes that jobs get. */
const makeMachine = Effect.fnUntraced(function* (threadIds: ReadonlyArray<string> = ["thread"]) {
  const parents = new Map([
    [USER_MANAGER, 1],
    [LAUNCHER, process.pid],
  ]);
  const scopes = new Map<string, Set<number>>();
  /** The jobs each new scope was started with. */
  const pulled: Array<ReadonlyArray<number>> = [];
  const onPull: Array<() => void> = [];
  /** What happens instead of a move, for the scope that is to take this job. */
  const refusals = new Map<number, Effect.Effect<void, ProcessRunner.ProcessTimeoutError>>();
  const add = (pid: number, parent: number) => {
    parents.set(pid, parent);
    scopes.set(unitOf(pid), (scopes.get(unitOf(pid)) ?? new Set()).add(pid));
  };
  const end = (pid: number) => {
    parents.delete(pid);
    scopes.get(unitOf(pid))?.delete(pid);
    for (const [child, parent] of parents) if (parent === pid) parents.set(child, USER_MANAGER);
  };
  const agents = threadIds.map((threadId, index) => ({ threadId, pid: AGENT * (index + 1) }));
  for (const { pid } of agents) add(pid, LAUNCHER);

  const files = FileSystem.makeNoop({
    readFileString: (path) => {
      const unit = /^\/sys\/fs\/cgroup\/agents\/own\/(.+)\/cgroup\.procs$/.exec(path)?.[1];
      if (unit !== undefined) return Effect.succeed([...scopes.get(unit)!, ""].join("\n"));
      const pid = Number(/^\/proc\/(\d+)\/stat$/.exec(path)?.[1]);
      const parent = parents.get(pid);
      return parent === undefined
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
            }),
          )
        : Effect.succeed(`${pid} (a (odd) name) S ${parent} ${pid} ${pid} 0 -1`);
    },
    readDirectory: () =>
      Effect.succeed(["own", "t3code-terminal-0000000a.scope", ...scopes.keys()]),
  });
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ args }) => {
      const pids = args.slice(args.indexOf("t3-jobs") + 1).map(Number);
      const move = Effect.sync(() => {
        for (const pid of pids) scopes.get(unitOf(pid))?.delete(pid);
        scopes.set(args[0]!, new Set(pids));
      });
      return Effect.gen(function* () {
        pulled.push(pids);
        yield* refusals.get(pids[0]!) ?? move;
        onPull.shift()?.();
        return {
          stdout: "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(refusals.has(pids[0]!) ? 1 : 0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      });
    },
  });
  const stopped: Array<string> = [];
  let looks = 0;
  let units = 0;
  const agentScope = yield* make.pipe(
    Effect.provideService(AgentScope, {
      ...AgentScope.defaultValue(),
      wrap: ({ command, args, name }) =>
        Effect.sync(() => {
          const unit = `t3code-${name}-000000${(++units).toString(16).padStart(2, "0")}.scope`;
          return { command, args: [unit, ...args], unit };
        }),
      controlGroups: Effect.sync(() => {
        looks++;
        return {
          slice: "/agents",
          scopes: agents.map(({ threadId, pid }) => ({
            path: `/agents/own/${unitOf(pid)}`,
            threadId,
            agent: "claude",
          })),
        };
      }),
      kill: () => Effect.succeed(true),
      stop: (unit) => Effect.sync(() => void stopped.push(unit)),
    }),
    Effect.provideService(FileSystem.FileSystem, files),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provide(layerConfig),
  );
  for (const { pid } of agents) yield* agentScope.hold(unitOf(pid), pid);
  const keepJobs = agentScope.keepJobs!;
  const inScope = (pid: number) => scopes.get(unitOf(pid))!.has(pid);
  const countLooks = () => looks;
  return {
    add,
    end,
    scopes,
    pulled,
    onPull,
    refusals,
    stopped,
    agentScope,
    keepJobs,
    inScope,
    countLooks,
  };
});

it.effect("what an agent detached leaves its scope, and everything it still runs stays", () =>
  Effect.gen(function* () {
    const { add, end, pulled, onPull, keepJobs } = yield* makeMachine();
    add(101, AGENT); // T3's holder
    add(110, AGENT); // the shell of a command that runs
    add(111, 110);
    add(120, LAUNCHER); // a tool server T3 started, with a helper
    add(121, 120);
    add(130, AGENT); // the shell that started a job, and the job with a process of its own
    add(131, 130);
    add(132, 131);
    yield* keepJobs;
    expect(pulled).toEqual([]);

    end(130);
    // The job starts another process just before it is moved.
    onPull.push(() => add(133, 131));
    yield* keepJobs;
    expect(pulled).toEqual([[131, 132], [133]]);
  }),
);

it.effect("jobs are let go while the agent works, and nothing is once it has ended", () =>
  Effect.gen(function* () {
    const { add, end, pulled, stopped, agentScope, keepJobs } = yield* makeMachine();
    add(110, AGENT);
    add(131, USER_MANAGER);
    yield* TestClock.adjust("10 seconds");
    add(141, USER_MANAGER);
    yield* agentScope.kill("thread");
    expect(pulled).toEqual([[131], [141]]);

    end(AGENT);
    yield* keepJobs;
    yield* agentScope.stop(unitOf(AGENT));
    yield* TestClock.adjust("1 minute");
    expect(pulled).toEqual([[131], [141]]);
    expect(stopped).toEqual([unitOf(AGENT)]);
  }),
);

it.effect("a job that cannot be moved is left, and costs no other agent its own", () =>
  Effect.gen(function* () {
    const { add, pulled, refusals, keepJobs, inScope } = yield* makeMachine(["a", "b", "c"]);
    for (const job of [150, 250, 350]) add(job, USER_MANAGER);
    refusals.set(
      150,
      new ProcessRunner.ProcessTimeoutError({ command: "sh", argumentCount: 3, timeoutMs: 2000 }),
    );
    refusals.set(250, Effect.void);
    yield* keepJobs;
    expect(pulled).toEqual([[150], [250], [350]]);
    expect([150, 250, 350].map(inScope)).toEqual([true, true, false]);
  }),
);

it.effect("sessions that end together wait for two looks at most", () =>
  Effect.gen(function* () {
    const { add, pulled, refusals, keepJobs, countLooks } = yield* makeMachine();
    const before = countLooks();
    const isMoved = yield* Deferred.make<void>();
    add(150, USER_MANAGER);
    refusals.set(150, Deferred.await(isMoved));
    const first = yield* Effect.forkChild(keepJobs, { startImmediately: true });
    // Detached while the first look is on its way, so all of these need another one.
    add(140, USER_MANAGER);
    const others = yield* Effect.forEach(Array.from({ length: 14 }), () =>
      Effect.forkChild(keepJobs, { startImmediately: true }),
    );
    yield* Deferred.succeed(isMoved, undefined);
    yield* Effect.forEach([first, ...others], Fiber.join, { discard: true });
    expect(countLooks() - before).toBe(2);
    expect(pulled.flat()).toContain(140);
  }),
);

it.effect(
  "a thread's jobs count for it, and end with it only when the machine is to be freed",
  () =>
    Effect.gen(function* () {
      const threadId = "thread:delegated-task:command%3Amcp%3A(1)/2";
      const { add, scopes, stopped, agentScope, keepJobs } = yield* makeMachine([
        threadId,
        "other",
      ]);
      scopes.set("t3code-job-ffffffffffff-other-0000000f.scope", new Set([900])); // of another server
      add(150, USER_MANAGER);
      add(250, USER_MANAGER);
      yield* keepJobs;
      const groups = yield* agentScope.controlGroups;
      const jobs = groups!.scopes.filter(({ agent }) => agent === "job");
      expect(jobs.map((job) => job.threadId)).toEqual([threadId, "other"]);
      for (const { path } of jobs) expect(path).toMatch(/^\/agents\/t3code-job-[\w:.\\-]+\.scope$/);

      const usage = (id: string, agent: string, memoryBytes: number, cpuCores: number | null) => ({
        threadId: ThreadId.make(id),
        agent,
        memoryBytes,
        cpuCores,
      });
      expect(
        perThread([
          usage(threadId, "claude", 1, null),
          usage("other", "codex", 5, 1),
          usage(threadId, "job", 9, 2),
        ]),
      ).toEqual([usage(threadId, "claude", 10, 2), usage("other", "codex", 5, 1)]);

      yield* agentScope.kill(threadId);
      expect(stopped).toEqual([]);
      yield* agentScope.kill(threadId, { withJobs: true });
      expect(stopped.map((unit) => `/agents/${unit}`)).toEqual([jobs[0]!.path]);
    }),
);
