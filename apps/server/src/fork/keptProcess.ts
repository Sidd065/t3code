// oxlint-disable effecttsgo/node-builtin-import -- a keeper has to outlive the server, and Effect ends what it started
/** A terminal in its keeper (terminalKeeper.ts), as T3 Code knows a process. */
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

import type { AgentScopeCommand } from "@t3tools/shared/AgentScope";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  type KeeperLaunch,
  type KeeperMessage,
  lineOf,
  type ServerMessage,
  takeLines,
} from "./terminalKeeper.ts";

/** A keeper needs a tenth of what Node.js would take for itself. */
const KEEPER_NODE_OPTIONS = "--max-old-space-size=64 --max-semi-space-size=1";

const About = Schema.Struct({
  threadId: Schema.String,
  terminalId: Schema.String,
  cwd: Schema.String,
  worktreePath: Schema.NullOr(Schema.String),
  env: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
  unsetEnv: Schema.Array(Schema.String),
  stopOnSettle: Schema.Boolean,
  shell: Schema.String,
  shellLabel: Schema.String,
});
export type About = typeof About.Type;

const Exit = Schema.Struct({ exitCode: Schema.Number, signal: Schema.NullOr(Schema.Number) });
const Hello = Schema.Struct({
  hello: Schema.Literal(1),
  startedAt: Schema.Number,
  pid: Schema.Number,
  device: Schema.optionalKey(Schema.String),
  cols: Schema.Number,
  rows: Schema.Number,
  about: About,
  unsaved: Schema.String,
  end: Schema.Number,
  exit: Schema.optionalKey(Exit),
});
const decodeHello = Schema.decodeUnknownOption(Schema.fromJsonString(Hello));
const encodeLaunch = (launch: KeeperLaunch) => JSON.stringify(launch);

class KeeperError extends Schema.TaggedError<KeeperError>()("KeeperError", {
  stage: Schema.Literals(["start", "connect"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return this.stage === "start"
      ? "The process that holds a terminal did not start."
      : "The process that holds a terminal did not answer.";
  }
}

/** The part of a terminal of T3 Code's manager that is needed here. */
export interface Session {
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly cols: number;
  readonly rows: number;
  readonly runtimeEnv: Record<string, string> | null;
  readonly runtimeUnsetEnv: ReadonlyArray<string>;
  readonly stopOnSettle: boolean;
  readonly history: object;
  readonly process: PtyAdapter.PtyProcess | null;
  readonly pendingProcessEvents: ReadonlyArray<
    { readonly type: "output"; readonly data: string } | { readonly type: "exit" } | undefined
  >;
  /** The start of a control sequence whose end has not come yet. It is not part of the history. */
  readonly pendingHistoryControlSequence: { readonly length: number };
}

export class KeptProcess implements PtyAdapter.PtyProcess {
  readonly hello: typeof Hello.Type;
  about: About;
  /** The terminal that has this process now. */
  session: Session | undefined;
  /** How much of all that the shell has written was handed on to it. */
  handedOn: number;
  typedAt = 0;
  private readonly socket: NodeNet.Socket;
  private readonly clock: Clock.Clock;
  /** Arrived before the intake was there. */
  private early: string;
  /** T3 Code's first listener stores the output. Everybody who listens later only watches. */
  private intake: ((data: string) => void) | null | undefined;
  private readonly watchers = new Set<(data: string) => void>();
  private exitEvent: PtyAdapter.PtyExitEvent | undefined;
  private readonly exitListeners = new Set<(event: PtyAdapter.PtyExitEvent) => void>();

  constructor(socket: NodeNet.Socket, clock: Clock.Clock, hello: typeof Hello.Type) {
    this.socket = socket;
    this.clock = clock;
    this.hello = hello;
    this.about = hello.about;
    this.handedOn = hello.end - hello.unsaved.length;
    this.early = hello.unsaved;
    this.exitEvent = hello.exit;
  }

  get pid(): number {
    return this.hello.pid;
  }

  get device(): string | undefined {
    return this.hello.device;
  }

  tell(message: ServerMessage): void {
    if (this.socket.writable) this.socket.write(lineOf(message));
  }

  receive(line: string): void {
    const message = JSON.parse(line) as KeeperMessage;
    if ("output" in message) this.handOn(message.output);
    else if (message.exit !== undefined) this.end(message.exit);
  }

  private handOn(data: string): void {
    if (this.intake) {
      this.handedOn += data.length;
      this.intake(data);
    } else if (this.intake === undefined) this.early += data;
    for (const watch of this.watchers) watch(data);
  }

  end(event: PtyAdapter.PtyExitEvent): void {
    if (this.exitEvent !== undefined) return;
    this.exitEvent = event;
    for (const listener of this.exitListeners) listener(event);
    this.exitListeners.clear();
  }

  /** Finish detaching before a replacement server can try to collect a shell's exit.
   * Returning at socket.end() can leave the keeper sending that exit to a dead listener. */
  leave(): Effect.Effect<void> {
    const socket = this.socket;
    return Effect.callback<void>((resume) => {
      if (socket.closed) return resume(Effect.void);
      const done = () => resume(Effect.void);
      socket.once("close", done);
      socket.end();
      return Effect.sync(() => {
        socket.off("close", done);
        socket.destroy();
      });
    }).pipe(
      Effect.interruptible,
      Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.void }),
    );
  }

  write(data: string | Buffer): void {
    this.typedAt = this.clock.currentTimeMillisUnsafe();
    this.tell(typeof data === "string" ? { input: data } : { bytes: data.toString("base64") });
  }

  resize(cols: number, rows: number): void {
    this.tell({ resize: [cols, rows] });
  }

  kill(signal = "SIGHUP"): void {
    this.tell({ signal });
  }

  onData(listener: (data: string) => void): () => void {
    if (this.intake !== undefined) {
      this.watchers.add(listener);
      return () => this.watchers.delete(listener);
    }
    this.intake = listener;
    const { early } = this;
    this.early = "";
    if (early !== "") this.handOn(early);
    return () => {
      this.intake = null;
    };
  }

  onExit(listener: (event: PtyAdapter.PtyExitEvent) => void): () => void {
    if (this.exitEvent !== undefined) {
      listener(this.exitEvent);
      return () => {};
    }
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }
}

export const startKeeper = (
  command: AgentScopeCommand,
  env: NodeJS.ProcessEnv,
  launch: KeeperLaunch,
) =>
  Effect.callback<NodeChildProcess.ChildProcess, KeeperError>((resume) => {
    const child = NodeChildProcess.spawn(command.command, command.args, {
      cwd: "/",
      detached: true,
      env: { ...env, NODE_OPTIONS: KEEPER_NODE_OPTIONS },
      stdio: "pipe",
    });
    const fail = (cause: unknown) =>
      resume(Effect.fail(new KeeperError({ stage: "start", cause })));
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      errors += text;
    });
    child.on("error", fail);
    child.on("close", () => fail(errors));
    child.stdout.once("data", () => {
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
      child.unref();
      resume(Effect.succeed(child));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(encodeLaunch(launch));
    return Effect.sync(() => child.kill("SIGKILL"));
  }).pipe(
    Effect.interruptible,
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(new KeeperError({ stage: "start", cause: "timed out" })),
    }),
  );

export const connect = (socketPath: string, clock: Clock.Clock) =>
  Effect.callback<KeptProcess, KeeperError>((resume) => {
    const socket = NodeNet.connect(socketPath);
    const fail = (cause: unknown) => {
      socket.destroy();
      resume(Effect.fail(new KeeperError({ stage: "connect", cause })));
    };
    let kept: KeptProcess | undefined;
    socket.setEncoding("utf8").on(
      "data",
      takeLines((line) => {
        if (kept !== undefined) return kept.receive(line);
        const hello = decodeHello(line);
        if (Option.isNone(hello)) return fail("unknown message");
        kept = new KeptProcess(socket, clock, hello.value);
        resume(Effect.succeed(kept));
      }),
    );
    socket.on("error", fail);
    // Without a word before, the keeper was killed, and the shell with it.
    socket.on("close", () => (kept ? kept.end({ exitCode: 0, signal: 9 }) : fail("closed")));
    return Effect.sync(() => socket.destroy());
  }).pipe(
    Effect.interruptible,
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.fail(new KeeperError({ stage: "connect", cause: "timed out" })),
    }),
  );

const isRefused = Schema.is(Schema.Struct({ code: Schema.Literal("ECONNREFUSED") }));

export const keepersFolder = (path: Path.Path, stateDir: string) =>
  path.join(stateDir, "fork-terminals");

/** Every terminal of this T3 home that still runs. Of the others only the socket is left. */
export const findAll = Effect.fn("keptProcess.findAll")(function* (stateDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clock = yield* Clock.Clock;
  const folder = keepersFolder(path, stateDir);
  const found = yield* Effect.forEach(
    yield* fileSystem.readDirectory(folder).pipe(Effect.orElseSucceed(() => [])),
    (name) =>
      connect(path.join(folder, name), clock).pipe(
        Effect.asSome,
        Effect.catch((error) =>
          (isRefused(error.cause)
            ? fileSystem.remove(path.join(folder, name), { force: true })
            : Effect.logWarning("fork.terminal-out-of-reach", { name, error })
          ).pipe(Effect.ignore({ log: true }), Effect.as(Option.none<KeptProcess>())),
        ),
      ),
    { concurrency: "unbounded" },
  );
  return found.flatMap(Option.toArray);
});

/** For the removal of the service, after which nobody would see them any more. */
export const endAll = Effect.fn("keptProcess.endAll")(function* (stateDir: string) {
  yield* Effect.forEach(
    yield* findAll(stateDir),
    (kept) => {
      const ended = Effect.callback<void>((resume) => {
        kept.onExit(() => resume(Effect.void));
      });
      const end = (signal: string) =>
        Effect.andThen(
          Effect.sync(() => kept.kill(signal)),
          ended,
        );
      return end("SIGHUP").pipe(
        Effect.timeoutOrElse({ duration: "1 second", orElse: () => end("SIGKILL") }),
      );
    },
    { concurrency: "unbounded", discard: true },
  );
});
