// oxlint-disable effecttsgo/node-builtin-import -- one of these runs for every open terminal, so it does without Effect
// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- there is no Effect runtime here
/**
 * Holds one terminal, so that it outlives the server: `t3 __terminal-keeper <socket>`. The server
 * that is connected gets what the shell writes. What no server has saved yet is kept for the next.
 *
 * A keeper can live for months while servers of other versions come and go. Its messages are lines
 * of JSON, and they may only ever be added to.
 */
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

/** What a keeper reads from its standard input. */
export interface KeeperLaunch {
  readonly shell: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly env: NodeJS.ProcessEnv;
  /** Handed to every server as it is. */
  readonly about: unknown;
}

export interface KeeperExit {
  readonly exitCode: number;
  readonly signal: number | null;
}

export type KeeperMessage =
  | {
      readonly hello: 1;
      readonly startedAt: number;
      readonly pid: number;
      readonly device?: string;
      readonly cols: number;
      readonly rows: number;
      readonly about: unknown;
      /** The end of what the shell has written so far. All of it is `end` UTF-16 units long. */
      readonly unsaved: string;
      readonly end: number;
      readonly exit?: KeeperExit;
    }
  | { readonly output: string }
  | { readonly exit: KeeperExit };

export interface ServerMessage {
  readonly input?: string;
  /** Input that is not text, in Base64. */
  readonly bytes?: string;
  readonly resize?: readonly [cols: number, rows: number];
  readonly signal?: string;
  /** The server has stored the first `saved` UTF-16 units of the output. */
  readonly saved?: number;
  readonly about?: unknown;
}

const UNSAVED_MAX = 2 * 1024 * 1024;
const PIECE_LENGTH = 4096;
/** How long an ended terminal waits for a server that wants to know. */
const EXIT_KEPT_MS = 24 * 60 * 60 * 1000;

export const lineOf = (message: KeeperMessage | ServerMessage) => `${JSON.stringify(message)}\n`;

export const takeLines = (take: (line: string) => void) => {
  let rest = "";
  return (text: string) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    lines.forEach(take);
  };
};

export async function runTerminalKeeper(socketPath: string): Promise<void> {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  const launch = JSON.parse(text) as KeeperLaunch;

  // An update removes the folder of this version, so nothing may be loaded after the start.
  const nodePty = NodeModule.createRequire(import.meta.url)(
    "node-pty",
  ) as typeof import("node-pty");
  const terminal = nodePty.spawn(launch.shell, [...launch.args], {
    cwd: launch.cwd,
    cols: launch.cols,
    rows: launch.rows,
    env: launch.env,
    name: "xterm-256color",
  });
  const { pid } = terminal;
  const device =
    "ptsName" in terminal && typeof terminal.ptsName === "string"
      ? { device: terminal.ptsName }
      : {};
  const startedAt = Date.now();

  let { cols, rows, about } = launch;
  let server: NodeNet.Socket | undefined;
  let exit: KeeperExit | undefined;
  let unsaved: string[] = [];
  let start = 0;
  let end = 0;

  const forgetUntil = (offset: number) => {
    while (start < offset && unsaved.length > 0) {
      const piece = unsaved[0]!;
      const rest = piece.slice(offset - start);
      start += piece.length - rest.length;
      if (rest === "") unsaved.shift();
      else unsaved[0] = rest;
    }
  };

  const send = (message: KeeperMessage) => {
    if (server !== undefined && !server.write(lineOf(message))) terminal.pause();
  };

  /** The exit was the last thing to say. A server that did not get it leaves the socket open for the next. */
  const finish = () => server?.end((error?: Error | null) => error || process.exit());

  terminal.onData((data) => {
    const last = unsaved.at(-1);
    if (last !== undefined && last.length + data.length <= PIECE_LENGTH) {
      unsaved[unsaved.length - 1] = last + data;
    } else unsaved.push(data);
    end += data.length;
    if (end - start > UNSAVED_MAX) {
      forgetUntil(end - UNSAVED_MAX);
      forgetUntil(start + unsaved[0]!.indexOf("\n") + 1);
    }
    send({ output: data });
  });

  terminal.onExit(({ exitCode, signal }) => {
    exit = { exitCode, signal: signal ?? null };
    send({ exit });
    finish();
    setTimeout(() => process.exit(), EXIT_KEPT_MS);
  });

  const receive = (line: string) => {
    const message = JSON.parse(line) as ServerMessage;
    if (message.saved !== undefined) forgetUntil(message.saved);
    if (message.about !== undefined) about = message.about;
    if (exit !== undefined) return;
    if (message.input !== undefined) terminal.write(message.input);
    if (message.bytes !== undefined) terminal.write(Buffer.from(message.bytes, "base64"));
    if (message.signal !== undefined) terminal.kill(message.signal);
    if (message.resize !== undefined) {
      [cols, rows] = message.resize;
      terminal.resize(cols, rows);
    }
  };

  process.on("exit", () => NodeFS.rmSync(socketPath, { force: true }));

  NodeNet.createServer((socket) => {
    server?.destroy();
    server = socket;
    socket.setEncoding("utf8");
    socket.on(
      "data",
      takeLines((line) => {
        try {
          receive(line);
        } catch {
          // A message of a newer server, or a terminal that ended just now.
        }
      }),
    );
    socket.on("drain", () => terminal.resume());
    socket.on("error", () => socket.destroy());
    const detach = () => {
      if (server !== socket) return;
      server = undefined;
      terminal.resume();
    };
    // A FIN retires this listener before Node finishes closing its side of the socket.
    socket.once("end", detach);
    socket.once("close", detach);
    terminal.resume();
    send({
      hello: 1,
      startedAt,
      pid,
      ...device,
      cols,
      rows,
      about,
      unsaved: unsaved.join(""),
      end,
      ...(exit === undefined ? {} : { exit }),
    });
    if (exit !== undefined) finish();
  }).listen(socketPath, () => process.stdout.write("ready\n"));
}
