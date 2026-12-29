import { expect, it } from "@effect/vitest";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import { make } from "./detachedJobs.ts";

const UNIT = "t3code-claude-00000001.scope";
const SCOPE = `/agents/own/${UNIT}`;
const USER_MANAGER = 7;
const LAUNCHER = 20;
const AGENT = 100;

/** Processes with their parents. `pulled` holds the jobs each new scope was started with. */
const makeMachine = Effect.gen(function* () {
  const parents = new Map([
    [USER_MANAGER, 1],
    [LAUNCHER, process.pid],
  ]);
  const inScope = new Set<number>();
  const pulled: Array<ReadonlyArray<number>> = [];
  const onPull: Array<() => void> = [];
  const add = (pid: number, parent: number) => {
    parents.set(pid, parent);
    inScope.add(pid);
  };
  const end = (pid: number) => {
    parents.delete(pid);
    inScope.delete(pid);
    for (const [child, parent] of parents) if (parent === pid) parents.set(child, USER_MANAGER);
  };
  add(AGENT, LAUNCHER);

  const files = FileSystem.makeNoop({
    readFileString: (path) => {
      const pid = Number(/^\/proc\/(\d+)\/stat$/.exec(path)?.[1]);
      const parent = parents.get(pid);
      if (path === `/sys/fs/cgroup${SCOPE}/cgroup.procs`) {
        return Effect.succeed([...inScope, ""].join("\n"));
      }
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
  });
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ args }) =>
      Effect.sync(() => {
        const pids = args.slice(args.indexOf("t3-jobs") + 1).map(Number);
        pulled.push(pids);
        for (const pid of pids) inScope.delete(pid);
        onPull.shift()?.();
        return {
          stdout: "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  const stopped: Array<string> = [];
  const agentScope = yield* make.pipe(
    Effect.provideService(AgentScope, {
      ...AgentScope.defaultValue(),
      controlGroups: Effect.succeed({
        slice: "/agents",
        scopes: [{ path: SCOPE, threadId: "thread", agent: "claude" }],
      }),
      stop: (unit) => Effect.sync(() => void stopped.push(unit)),
    }),
    Effect.provideService(FileSystem.FileSystem, files),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.provideService(HostProcess.Platform, "linux"),
  );
  yield* agentScope.hold(UNIT, AGENT);
  return { add, end, pulled, onPull, stopped, agentScope, keepJobs: agentScope.keepJobs! };
});

it.effect("what an agent detached leaves its scope, and everything it still runs stays", () =>
  Effect.gen(function* () {
    const { add, end, pulled, onPull, keepJobs } = yield* makeMachine;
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
    const { add, end, pulled, stopped, agentScope, keepJobs } = yield* makeMachine;
    add(110, AGENT);
    add(131, USER_MANAGER);
    yield* TestClock.adjust("10 seconds");
    add(141, USER_MANAGER);
    yield* agentScope.kill("thread");
    expect(pulled).toEqual([[131], [141]]);

    end(AGENT);
    yield* keepJobs;
    yield* agentScope.stop(UNIT);
    yield* TestClock.adjust("1 minute");
    expect(pulled).toEqual([[131], [141]]);
    expect(stopped).toEqual([UNIT]);
  }),
);
