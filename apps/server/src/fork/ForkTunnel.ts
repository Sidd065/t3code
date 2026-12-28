/**
 * Makes this server reachable through a Cloudflare tunnel of one's own: its token is in the file
 * tunnel.token beside service.env. T3 Code runs the tunnel like one of T3 Connect. It watches the
 * connection, starts it again and knows its address. The word `guests=<host name>` in that file
 * names a second address, which share links lead to.
 */
import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CLOUD_ENDPOINT_CONFIRMED_ORIGIN,
  CLOUD_ENDPOINT_RUNTIME_CONFIG,
  decodeRuntimeConfig,
  encodeConfirmedOriginJson,
  encodeEndpointRuntimeConfigJson,
} from "../cloud/config.ts";
import { parseManagedEndpointLocalOrigin } from "../cloud/linkChecks.ts";
import * as ServerConfig from "../config.ts";
import { isProcessAlive, type PersistedServerRuntimeState } from "../serverRuntimeState.ts";

const TOKEN_FILE = "tunnel.token";
/** Tells it from a tunnel of T3 Connect. */
const TUNNEL_NAME = "own";

const GUESTS = "guests=";

const readTunnelFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const file = path.join(baseDir, TOKEN_FILE);
  const text = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : "";
  const words = text.split(/\s+/).filter((word) => word !== "");
  return {
    // Cloudflare shows the token at the end of a command, which may be copied as a whole.
    token: words.filter((word) => !word.startsWith(GUESTS)).at(-1) ?? null,
    guestHost: words.find((word) => word.startsWith(GUESTS))?.slice(GUESTS.length) || null,
  };
});

/** The host name that is for guests only, or null when the file names none. */
export const guestHost = Effect.map(readTunnelFile, (file) => file.guestHost).pipe(
  Effect.orElseSucceed(() => null),
);

/** Call before T3 Code starts the tunnel it has stored. */
export const prepareOwnTunnel = Effect.fn("ForkTunnel.prepareOwnTunnel")(
  function* (localOrigin: string) {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const { token } = yield* readTunnelFile;
    if (token === null) {
      const stored = Option.flatMap(yield* secrets.get(CLOUD_ENDPOINT_RUNTIME_CONFIG), (bytes) =>
        decodeRuntimeConfig(new TextDecoder().decode(bytes)),
      );
      if (!Option.exists(stored, ({ tunnelName }) => tunnelName === TUNNEL_NAME)) return;
      yield* secrets.remove(CLOUD_ENDPOINT_RUNTIME_CONFIG);
      yield* secrets.remove(CLOUD_ENDPOINT_CONFIRMED_ORIGIN);
      return;
    }
    const config: RelayManagedEndpointRuntimeConfig = {
      providerKind: "cloudflare_tunnel",
      connectorToken: token,
      tunnelName: TUNNEL_NAME,
    };
    const { origin } = parseManagedEndpointLocalOrigin(localOrigin);
    const encoder = new TextEncoder();
    yield* secrets.set(
      CLOUD_ENDPOINT_RUNTIME_CONFIG,
      encoder.encode(yield* encodeEndpointRuntimeConfigJson(config)),
    );
    yield* secrets.set(
      CLOUD_ENDPOINT_CONFIRMED_ORIGIN,
      encoder.encode(yield* encodeConfirmedOriginJson({ config, origin })),
    );
  },
  Effect.catch((cause) =>
    Effect.logWarning(`Could not read the tunnel from ${TOKEN_FILE}`, { cause }),
  ),
);

/**
 * Cloudflare puts a counter of visits into every page that passes it, unless the page says that
 * nobody may change it. Our own compression heeds that as well, so it has to come first.
 */
export const layerPagesStayAsTheyAre = HttpRouter.middleware(
  (httpEffect) =>
    HttpEffect.appendPreResponseHandler((_request, response) =>
      Effect.succeed(
        response.headers["content-type"]?.startsWith("text/html")
          ? HttpServerResponse.setHeader(
              response,
              "cache-control",
              [response.headers["cache-control"], "no-transform"].filter(Boolean).join(", "),
            )
          : response,
      ),
    ).pipe(Effect.andThen(httpEffect)),
  { global: true },
);

/** Where other devices reach a running server, or null without a tunnel. */
export const tunnelAddress = ({ connectTunnel }: PersistedServerRuntimeState): string | null =>
  connectTunnel !== undefined && isProcessAlive(connectTunnel.pid)
    ? `https://${connectTunnel.hostname}`
    : null;
