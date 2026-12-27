/**
 * `t3 rpc <call> [json]`: any call the clients make, from a terminal or a script on the running
 * server. It prints the answer as JSON, so setup scripts need no client of their own.
 */
import * as NodeWS from "@effect/platform-node/NodeWS";
import { AuthAdministrativeClientScopes } from "@t3tools/contracts/auth";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { baseDirFlag, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";

class RpcCommandError extends Schema.TaggedError<RpcCommandError>()("RpcCommandError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override readonly [Runtime.errorReported] = false;
}
const isRpcCommandError = Schema.is(RpcCommandError);
const isRpcClientError = Schema.is(RpcClientError.RpcClientError);

const encodeAnswer = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const print = (value: unknown) => Effect.flatMap(encodeAnswer(value ?? null), Console.log);

type AnyCall = ReturnType<(typeof WsRpcGroup.requests)["get"]>;

const request = Effect.fn("rpcCli.request")(function* (
  call: string,
  { payloadSchema }: NonNullable<AnyCall>,
  json: string,
  follow: boolean,
) {
  const payload = yield* Schema.decodeEffect(Schema.fromJsonString(payloadSchema))(json).pipe(
    Effect.mapError(
      (cause) => new RpcCommandError({ message: `The input does not fit ${call}.`, cause }),
    ),
  );
  const client = yield* RpcClient.make(WsRpcGroup, { flatten: true });
  // The call is chosen at run time, and its own schema checked the input above.
  const answer = (
    client as unknown as (
      call: string,
      payload: unknown,
    ) => Effect.Effect<unknown, Error> | Stream.Stream<unknown, Error>
  )(call, payload);
  if (!Stream.isStream(answer)) return yield* Effect.flatMap(answer, print);
  yield* Stream.runForEach(follow ? answer : Stream.take(answer, 1), print);
});

const run = Effect.fn("rpcCli.run")(
  function* (flags: {
    readonly call: string;
    readonly input: string;
    readonly follow: boolean;
    readonly baseDir: Option.Option<string>;
  }) {
    const rpc = (WsRpcGroup.requests as ReadonlyMap<string, AnyCall>).get(flags.call);
    if (rpc === undefined) {
      return yield* new RpcCommandError({ message: `There is no call named ${flags.call}.` });
    }
    const stdio = yield* Stdio.Stdio;
    const input =
      flags.input === "-"
        ? yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)
        : flags.input;
    const config = yield* resolveCliAuthConfig(
      { baseDir: flags.baseDir },
      yield* GlobalFlag.LogLevel,
      { quietLogs: true, prepareDirectories: false },
    );
    const state = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
    if (Option.isNone(state)) {
      return yield* new RpcCommandError({
        message: "No server is running here. Start it, or select its --base-dir.",
      });
    }
    const url = new URL("/ws", state.value.origin);
    url.searchParams.set(
      ORCHESTRATION_PROTOCOL_QUERY_PARAM,
      String(ORCHESTRATION_PROTOCOL_VERSION),
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    yield* Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      yield* Effect.acquireUseRelease(
        auth.issueSession({
          scopes: AuthAdministrativeClientScopes,
          subject: "cli",
          label: "t3 rpc cli",
          ttl: Duration.hours(1),
        }),
        (session) =>
          request(flags.call, rpc, input, flags.follow).pipe(
            Effect.scoped,
            Effect.provide(
              RpcClient.layerProtocolSocket().pipe(
                Layer.provide(
                  Socket.layerWebSocket(url.toString(), {
                    headers: { authorization: `Bearer ${session.token}` },
                  }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
                ),
                Layer.provide(RpcSerialization.layerJson),
              ),
            ),
          ),
        (session) => auth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
      );
    }).pipe(
      Effect.provide(
        EnvironmentAuth.layerRuntime.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerConfig.layer(config)),
        ),
      ),
      Effect.provideService(Logger.LogToStderr, true),
    );
  },
  Effect.mapError((cause) =>
    isRpcCommandError(cause)
      ? cause
      : new RpcCommandError({
          // A refused call says why. A lost connection has no words for people.
          message:
            cause instanceof Error && !isRpcClientError(cause)
              ? cause.message
              : "The running server did not answer.",
          cause,
        }),
  ),
  Effect.tapError(({ message }) => Console.error(message)),
);

export const rpcCommand = Command.make("rpc", {
  baseDir: baseDirFlag,
  call: Argument.String("call").pipe(
    Argument.withDescription("The call to make, such as server.getSettings."),
  ),
  input: Argument.String("input").pipe(
    Argument.withDescription(
      "Its input as JSON, or - to read that from stdin, which keeps a token out of the process list.",
    ),
    Argument.withDefault("{}"),
  ),
  follow: Flag.Boolean("follow").pipe(
    Flag.withDescription("Keep printing each change instead of only the present state."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Make any call on the running server, as JSON."),
  Command.withHandler(run),
);
