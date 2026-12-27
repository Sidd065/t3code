/**
 * Takes what phones post, such as an answer from a notification. Anybody can reach the route, so a
 * post counts only when the key of a registered phone encrypted it.
 */
import {
  FORK_PUSH_POST_PATH,
  ForkPushPost,
  ForkPushPostResult,
} from "@t3tools/contracts/fork/push";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ForkPush } from "./ForkPush.ts";
import { ForkRuntime } from "./ForkRuntime.ts";

/** Room for a long typed answer. */
const BODY_MAX_BYTES = 128 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const decodePost = Schema.decodeUnknownOption(ForkPushPost);
const respond = HttpServerResponse.schemaJson(ForkPushPostResult);
/** 410 and not 404, which a tunnel also answers while the server is down. */
const nobody = (status: 400 | 410) => HttpServerResponse.empty({ status, headers: NO_STORE });

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const runtime = yield* Effect.serviceOption(ForkRuntime);
    return HttpRouter.add(
      "POST",
      FORK_PUSH_POST_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (Number(request.headers["content-length"] ?? "0") > BODY_MAX_BYTES) return nobody(400);
        const body = yield* request.json.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(BODY_MAX_BYTES)),
          Effect.option,
        );
        const post = Option.flatMap(body, decodePost);
        if (Option.isNone(post)) return nobody(400);
        if (Option.isNone(runtime)) return nobody(410);
        const result = yield* ForkPush.use(({ receive }) => receive(post.value)).pipe(
          Effect.provide(runtime.value),
        );
        return result === null
          ? nobody(410)
          : yield* Effect.orDie(respond(result, { headers: NO_STORE }));
      }),
    );
  }),
);
