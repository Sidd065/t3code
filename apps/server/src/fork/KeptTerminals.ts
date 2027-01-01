/**
 * Terminals that survive a restart of the server. Where the server is the background service of a
 * Linux machine, each terminal is held by a small process of its own (terminalKeeper.ts) in its own
 * systemd scope. A server that stops leaves it alone, and the next one takes it back together with
 * everything the shell wrote in between. Everywhere else terminals stay as T3 Code has them.
 */
import type { TerminalOpenInput } from "@t3tools/contracts/terminal";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, selfInvocationArgs } from "@t3tools/shared/nodeRuntime";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { resolveServiceLauncherMode } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import {
  type About,
  connect,
  findAll,
  keepersFolder,
  KeptProcess,
  type Session,
  startKeeper,
} from "./keptProcess.ts";

/** Linux takes no longer name for a socket. */
const SOCKET_PATH_MAX_BYTES = 107;

interface Shell {
  readonly shell: string;
  readonly shellLabel: string;
}

interface Launch extends Shell {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}

interface Started extends Shell {
  readonly process: PtyAdapter.PtyProcess;
}

export interface KeptTerminalsShape {
  /** Starts a terminal that is kept, or nothing where that is not possible. */
  readonly start: (session: Session, launch: Launch) => Effect.Effect<Started | undefined>;
  readonly keeps: (process: PtyAdapter.PtyProcess) => boolean;
  /** Whether the server before this one left this terminal running, and nobody took it back yet. */
  readonly isLeft: (terminal: Pick<Session, "threadId" | "terminalId">) => boolean;
  readonly takeBack: (session: Session) => Started | undefined;
  /** Opens every terminal that was left. */
  readonly reopen: <E, R>(
    open: (
      input: TerminalOpenInput & { readonly unsetEnv: ReadonlyArray<string> },
    ) => Effect.Effect<unknown, E, R>,
  ) => Effect.Effect<void, never, R>;
  /** Call when the text of a terminal is read for storing it, and the result once it is stored. */
  readonly storing: (history: object) => () => void;
  /** When somebody last typed in a terminal that is kept, in milliseconds. */
  readonly typedAt: (pid: number | null) => number | undefined;
}

export const KeptTerminals = Context.Reference<KeptTerminalsShape>("t3/fork/KeptTerminals", {
  defaultValue: () => ({
    start: () => Effect.undefined,
    keeps: () => false,
    isLeft: () => false,
    takeBack: () => undefined,
    reopen: () => Effect.void,
    storing: () => () => {},
    typedAt: () => undefined,
  }),
});

const aboutOf = (session: Session, { shell, shellLabel }: Shell): About => ({
  threadId: session.threadId,
  terminalId: session.terminalId,
  cwd: session.cwd,
  worktreePath: session.worktreePath,
  env: session.runtimeEnv,
  unsetEnv: session.runtimeUnsetEnv,
  stopOnSettle: session.stopOnSettle,
  shell,
  shellLabel,
});

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const agentScope = yield* AgentScope;
  const clock = yield* Clock.Clock;
  if ((yield* HostProcess.Platform) !== "linux") return KeptTerminals.defaultValue();

  const self = yield* resolveSelfInvocation();
  const { managed } = yield* resolveServiceLauncherMode().pipe(
    Effect.orElseSucceed(() => ({ managed: false })),
  );
  const folder = keepersFolder(path, stateDir);

  const all = new Map<number, KeptProcess>();
  const add = (kept: KeptProcess) => {
    all.set(kept.pid, kept);
    kept.onExit(() => all.delete(kept.pid));
    return kept;
  };
  yield* Effect.addFinalizer(() =>
    Effect.forEach([...all.values()], (kept) => kept.leave(), {
      concurrency: "unbounded",
      discard: true,
    }),
  );

  const keyOf = ({ threadId, terminalId }: Pick<Session, "threadId" | "terminalId">) =>
    `${threadId}\u0000${terminalId}`;
  const left = new Map<string, KeptProcess>();
  const found = yield* findAll(stateDir);
  for (const kept of found.sort((a, b) => a.hello.startedAt - b.hello.startedAt)) {
    // The server stopped while it was replacing the older one.
    left.get(keyOf(kept.about))?.kill("SIGKILL");
    left.set(keyOf(kept.about), add(kept));
  }

  const start = Effect.fn("KeptTerminals.start")(
    function* (session: Session, launch: Launch) {
      const socketPath = path.join(folder, `${(yield* random.uuidV4()).slice(0, 13)}.sock`);
      if (!managed || Buffer.byteLength(socketPath) > SOCKET_PATH_MAX_BYTES) return undefined;
      const command = yield* agentScope.wrap({
        command: self.command,
        args: selfInvocationArgs(self, ["__terminal-keeper", socketPath]),
        name: "terminal",
        env: launch.env,
        survivesRestart: true,
      });
      // In the server's own unit it would end with the server.
      if (command.unit === undefined) return undefined;
      yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 });
      const about = aboutOf(session, launch);
      const { env } = launch;
      const keeper = yield* startKeeper(command, env, {
        shell: launch.command,
        args: launch.args,
        cwd: session.cwd,
        cols: session.cols,
        rows: session.rows,
        env,
        about,
      });
      const process = add(
        yield* connect(socketPath, clock).pipe(
          Effect.tapError(() => Effect.sync(() => keeper.kill("SIGKILL"))),
        ),
      );
      process.session = session;
      process.typedAt = clock.currentTimeMillisUnsafe();
      return { process, shell: launch.shell, shellLabel: launch.shellLabel };
    },
    Effect.catch((error) =>
      Effect.logWarning("fork.terminal-not-kept", { error }).pipe(Effect.as(undefined)),
    ),
  );

  return {
    start,
    keeps: (process) => process instanceof KeptProcess,
    isLeft: (terminal) => left.has(keyOf(terminal)),
    takeBack: (session) => {
      const process = left.get(keyOf(session));
      if (process === undefined) return undefined;
      left.delete(keyOf(session));
      process.session = session;
      return { process, shell: process.about.shell, shellLabel: process.about.shellLabel };
    },
    reopen: (open) =>
      Effect.forEach(
        [...left.values()],
        ({ about: { env, shell: _shell, shellLabel: _shellLabel, ...about }, hello }) =>
          open({
            ...about,
            ...(env === null ? {} : { env }),
            cols: hello.cols,
            rows: hello.rows,
          }).pipe(Effect.ignoreCause({ log: true })),
        { discard: true },
      ),
    storing: (history) => {
      const process = [...all.values()].find(({ session }) => session?.history === history);
      const session = process?.session;
      if (process === undefined || session?.process !== process) return () => {};
      const { pendingHistoryControlSequence: held, pendingProcessEvents } = session;
      const waiting = pendingProcessEvents.reduce(
        (sum, event) => (event?.type === "output" ? sum + event.data.length : sum),
        held.length,
      );
      const saved = process.handedOn - waiting;
      const about = aboutOf(session, process.about);
      return () => {
        const isNews = about.stopOnSettle !== process.about.stopOnSettle;
        process.about = about;
        process.tell(isNews ? { saved, about } : { saved });
      };
    },
    typedAt: (pid) => (pid === null ? undefined : all.get(pid)?.typedAt),
  } satisfies KeptTerminalsShape;
});

export const layer = Layer.effect(KeptTerminals, make);
