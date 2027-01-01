import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PtySpawnError } from "@t3tools/shared/PtyAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import packageJson from "../../package.json" with { type: "json" };
import { ServiceLauncherHostProcess } from "../cloud/serviceLauncherClient.ts";
import { SERVICE_LAUNCHER_CONTEXT_ENV } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { endAll } from "./keptProcess.ts";
import * as KeptTerminals from "./KeptTerminals.ts";

const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

/** The server is a service of this machine, started from the source and with a systemd scope for each terminal. */
const layerService = Layer.mergeAll(
  Layer.succeed(HostProcess.Platform, "linux"),
  Layer.succeed(HostProcess.Arguments, [
    process.execPath,
    `${import.meta.dirname.slice(0, -"/fork".length)}/bin.ts`,
  ]),
  Layer.succeed(HostProcess.Environment, {
    [SERVICE_LAUNCHER_CONTEXT_ENV]: `{"protocol":3,"childVersion":"${packageJson.version}"}`,
  }),
  Layer.succeed(ServiceLauncherHostProcess, {
    connected: true,
    send: () => true,
    on: () => {},
    off: () => {},
  }),
  Layer.succeed(AgentScope, {
    ...AgentScope.defaultValue(),
    // A test that fails leaves nothing behind for longer than a minute.
    wrap: ({ command, args }) =>
      Effect.succeed({
        command: "timeout",
        args: ["--signal=KILL", "60", command, ...args],
        unit: "test.scope",
      }),
  }),
);

const machine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fork-kept-" }));
  const terminal = { cwd, threadId: "thread", terminalId: "term-1", env: { FROM: "project" } };

  const layerServer = Layer.effect(
    TerminalManager.TerminalManager,
    TerminalManager.makeWithOptions({
      logsDir: `${cwd}/logs`,
      env: { PATH: "/usr/bin:/bin" },
      shellResolver: () => "/bin/sh",
      ptyAdapter: { spawn: () => Effect.fail(new PtySpawnError({ adapter: "T3 Code" })) },
    }),
  ).pipe(Layer.provide(KeptTerminals.layer), Layer.provide(ServerConfig.layerTest(cwd, cwd)));

  const startServer = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const manager = Context.get(
      yield* Layer.buildWithScope(layerServer, scope),
      TerminalManager.TerminalManager,
    );
    const screen = yield* SubscriptionRef.make("");
    const known = (yield* manager.listMetadata).map(({ pid }) => pid);
    yield* manager.attachStream(terminal, (event) =>
      SubscriptionRef.update(screen, (text) => {
        if (event.type === "output") return text + event.data;
        if (event.type === "exited") return `${text}[exited ${event.exitCode}]`;
        if (event.type !== "snapshot") return text;
        const { exitCode, history, status } = event.snapshot;
        return status === "exited" ? `${history}[exited ${exitCode}]` : history;
      }),
    );
    return {
      ...manager,
      /** What the server knew before anybody opened a terminal. */
      known,
      pid: (yield* manager.listMetadata)[0]?.pid,
      type: (data: string) => manager.write({ ...terminal, data: `${data}\r` }),
      shows: (words: RegExp) =>
        SubscriptionRef.changes(screen).pipe(
          Stream.filter((text) => words.test(text)),
          Stream.runHead,
          Effect.andThen(SubscriptionRef.get(screen)),
        ),
      stop: Scope.close(scope, Exit.void),
    };
  });
  return { fs, cwd, terminal, startServer };
});

it.layer(Layer.mergeAll(layerNode, ProcessRunner.layer.pipe(Layer.provide(layerNode))), {
  excludeTestServices: true,
})("terminals that are kept", (it) => {
  it.effect("run on while the server restarts, and nothing they write is lost", () =>
    Effect.gen(function* () {
      const { cwd, fs, startServer, terminal } = yield* machine;
      const first = yield* startServer;
      yield* first.type(
        "mkfifo go went; while echo '\\033[1mready'; read word <go; do echo heard-$word; echo >went; done",
      );
      const text = yield* first.shows(/ready\r\n/);
      yield* first.resize({ ...terminal, cols: 90, rows: 20 });
      yield* first.rename({ ...terminal, name: "Build shell" });
      yield* first.stop;
      yield* fs.writeFileString(`${cwd}/go`, "one\n");
      yield* fs.readFileString(`${cwd}/went`);

      const second = yield* startServer;
      expect(second.known).toEqual([first.pid]);
      expect((yield* second.listMetadata)[0]?.label).toBe("Build shell");
      const longer = yield* second.shows(/one\r\n.*ready\r\n/s);
      expect(longer).toBe(`${text}heard-one\r\n\u001b[1mready\r\n`);
      yield* second.stop;
      yield* fs.writeFileString(`${cwd}/go`, "two\n");
      yield* fs.readFileString(`${cwd}/went`);

      const third = yield* startServer;
      expect(yield* third.open(terminal)).toMatchObject({ pid: first.pid, cols: 90, rows: 20 });
      expect(yield* third.shows(/two\r\n.*ready\r\n/s)).toBe(
        `${longer}heard-two\r\n\u001b[1mready\r\n`,
      );
      yield* third.type("\u0003echo still-$((40 + 2))");
      yield* third.shows(/still-42/);
      yield* third.close(terminal);
      expect(yield* fs.exists(`/proc/${first.pid}`)).toBe(false);
    }).pipe(Effect.provide(layerService)),
  );

  it.effect("are not for a server that somebody started by hand", () =>
    Effect.gen(function* () {
      const { fs, cwd, startServer } = yield* machine;
      const { listMetadata } = yield* startServer;
      expect(yield* listMetadata).toMatchObject([{ status: "error" }]);
      expect(yield* fs.exists(`${cwd}/userdata/fork-terminals`)).toBe(false);
    }).pipe(Effect.provideService(HostProcess.Environment, {}), Effect.provide(layerService)),
  );

  it.effect("are known as ended when that happened while the server was away", () =>
    Effect.gen(function* () {
      const { cwd, fs, startServer } = yield* machine;
      const before = yield* startServer;
      yield* before.type("mkfifo go; echo ready; read word <go; echo bye-$word; exit 3");
      const text = yield* before.shows(/ready\r\n/);
      yield* before.stop;
      yield* fs.writeFileString(`${cwd}/go`, "now\n");

      const after = yield* startServer;
      expect(after.known).toHaveLength(1);
      expect(yield* after.shows(/exited/)).toBe(`${text}bye-now\r\n[exited 3]`);
    }).pipe(Effect.provide(layerService)),
  );

  it.effect(
    "start again under their old text after a restart of the machine, and end with the service",
    () =>
      Effect.gen(function* () {
        const { cwd, fs, startServer } = yield* machine;
        const before = yield* startServer;
        yield* before.type("echo kept-$PPID");
        const keeper = Number(/kept-(\d+)\r/.exec(yield* before.shows(/kept-\d+\r/))?.[1]);
        process.kill(keeper, "SIGKILL");
        yield* before.shows(/exited/);
        yield* before.stop;

        const after = yield* startServer;
        expect(after.known).toEqual([]);
        expect(after.pid).not.toBe(before.pid);
        yield* after.shows(/kept-\d+\r/);
        expect(yield* fs.readDirectory(`${cwd}/userdata/fork-terminals`)).toHaveLength(1);

        yield* after.stop;
        yield* endAll(`${cwd}/userdata`);
        expect(yield* fs.exists(`/proc/${after.pid}`)).toBe(false);
      }).pipe(Effect.provide(layerService)),
  );
});
