import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

/** What "Network access" says on a page that came through the machine's own tunnel. */
export function throughTunnelText(): string | null {
  const { hostname, origin } = window.location;
  return isLocalLoopbackHost(hostname)
    ? null
    : `The server itself listens only on this machine. Your tunnel makes it reachable at ${origin}.`;
}
