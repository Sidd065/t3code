import type { LinkOrigins } from "@t3tools/shared/fork/ownLinks";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { connectionRouteKind, connectionRoutes, routeHttpBaseUrl } from "../connection/routes.ts";
import type { EnvironmentCatalogState } from "../state/connections.ts";

/** An address that works from everywhere comes first, and one inside the machine itself last. */
export function machineUrls(entries: ReadonlyArray<ConnectionCatalogEntry>): ReadonlyArray<string> {
  const urls: [Array<string>, Array<string>, Array<string>] = [[], [], []];
  for (const route of entries.flatMap(connectionRoutes)) {
    const url = routeHttpBaseUrl(route);
    if (url === null) continue;
    urls[url.startsWith("https:") ? 0 : connectionRouteKind(route) === "loopback" ? 2 : 1].push(
      url,
    );
  }
  return [...new Set(urls.flat())];
}

/** Lets a copied link lead to the machine itself. */
export const linkOrigins =
  (readCatalog: () => EnvironmentCatalogState): LinkOrigins =>
  (environmentId) => {
    const { entries } = readCatalog();
    const entry = environmentId === null ? undefined : entries.get(environmentId);
    const [url] = machineUrls(
      environmentId === null
        ? [...entries.values()].filter(({ enabled }) => enabled)
        : entry === undefined
          ? []
          : [entry],
    );
    return url === undefined ? null : new URL(url).origin;
  };
