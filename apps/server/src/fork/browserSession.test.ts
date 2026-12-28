import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { keepBrowserSignedIn } from "./browserSession.ts";

const layerSessions = SessionStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
    }),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "fork-browser-session-" })),
);

const auth = {
  policy: "remote-reachable",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "session",
} as const;

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))("a browser's sign-in", (it) => {
  it.effect("lasts while the browser is used, and ends a month after the last use", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const { token, sessionId } = yield* sessions.issue({ method: "browser-session-cookie" });
      const use = keepBrowserSignedIn(sessions, {
        authenticated: true,
        auth,
        sessionMethod: "browser-session-cookie",
        sessionId,
      });

      for (let month = 0; month < 4; month += 1) {
        yield* TestClock.adjust("29 days");
        yield* sessions.verify(token);
        yield* use;
      }
      yield* TestClock.adjust("31 days");
      expect(Exit.isFailure(yield* Effect.exit(sessions.verify(token)))).toBe(true);
      yield* use;
      expect(Exit.isFailure(yield* Effect.exit(sessions.verify(token)))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerSessions, TestClock.layer()))),
  );
});
