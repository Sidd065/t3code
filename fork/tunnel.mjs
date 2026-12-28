#!/usr/bin/env node
// Gives a machine a permanent address, and one for its share links, through a Cloudflare tunnel:
//
//   node fork/tunnel.mjs laptop.example.org [port] > ~/.t3/tunnel.token
//
// The server reads that file when it starts. Needs CLOUDFLARE_API_TOKEN with the permissions
// Zone: Read, DNS: Edit and Cloudflare Tunnel: Edit. Running it again changes nothing.
const API = "https://api.cloudflare.com/client/v4";
/** All that the page behind a share link asks for. The app itself is not at the guests' address. */
const GUEST_PATHS =
  "^/(guest$|api/guest/|assets/|favicon|apple-touch-icon|icon-|manifest[.]webmanifest$)";
const [hostname, port = "3773"] = process.argv.slice(2);
// Not share.laptop.example.org: Cloudflare's free certificate covers one level below the zone.
const guests = `share-${hostname}`;
const key = process.env.CLOUDFLARE_API_TOKEN;

function stop(problem) {
  console.error(`tunnel: ${problem}`);
  process.exit(1);
}

async function call(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok || answer.success === false) {
    const reasons = (answer.errors ?? []).map(({ message }) => message).join("; ");
    stop(`${method} ${path.split("?")[0]}: ${reasons || response.status}`);
  }
  return answer.result;
}

/** laptop.example.org can belong to the zone example.org. */
async function findZone() {
  const labels = hostname.split(".");
  for (let first = 1; first < labels.length - 1; first += 1) {
    const [zone] = await call("GET", `/zones?name=${labels.slice(first).join(".")}`);
    if (zone !== undefined) return zone;
  }
  return stop(`this API token sees no zone for ${hostname}`);
}

if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/.test(hostname ?? "") || !/^\d+$/.test(port)) {
  stop("usage: node fork/tunnel.mjs <name.example.org> [port]");
}
if (!key) stop("CLOUDFLARE_API_TOKEN is not set");

const zone = await findZone();
const tunnels = `/accounts/${zone.account.id}/cfd_tunnel`;
const [existing] = await call("GET", `${tunnels}?name=${hostname}&is_deleted=false`);
const tunnel =
  existing ?? (await call("POST", tunnels, { name: hostname, config_src: "cloudflare" }));
// T3 Code compares this address with its own, so it has to be 127.0.0.1 and not localhost.
const service = `http://127.0.0.1:${port}`;
await call("PUT", `${tunnels}/${tunnel.id}/configurations`, {
  config: {
    // The first name is the one that T3 Code takes for the address of the machine.
    ingress: [
      { hostname, service },
      { hostname: guests, path: GUEST_PATHS, service },
      { service: "http_status:404" },
    ],
  },
});

const target = `${tunnel.id}.cfargotunnel.com`;
const records = `/zones/${zone.id}/dns_records`;
for (const name of [hostname, guests]) {
  const [record] = await call("GET", `${records}?name=${name}`);
  if (record === undefined) {
    await call("POST", records, { type: "CNAME", name, content: target, proxied: true });
  } else if (record.content !== target) {
    stop(`${name} already leads to ${record.content}. Remove that record first.`);
  }
}

console.error(`https://${hostname} leads to port ${port} of the machine that gets this line,`);
console.error(`and https://${guests} to the threads that it shares.`);
console.log(`guests=${guests} ${await call("GET", `${tunnels}/${tunnel.id}/token`)}`);
