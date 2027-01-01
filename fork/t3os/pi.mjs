// Pi extension for full-access Agent Companion threads on a T3OS host.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

const desktop = "/usr/local/lib/t3os/desktop_mcp.py";
const lookup = "/usr/local/lib/t3os/agent-shell.sh";
const manifest = "/etc/t3os/AGENTS.md";

export default function t3os(pi) {
  const env = process.env;
  const thread = env.T3CODE_THREAD_ID;
  if (
    !thread ||
    env.T3_PI_RUNTIME_MODE !== "full-access" ||
    ![desktop, lookup, manifest].every((path) => NodeFS.existsSync(path))
  )
    return;

  // T3OS keys allow only letters, digits and hyphens. Stripping punctuation
  // from arbitrary thread IDs would let different threads share a screen.
  const key = "pi-" + NodeCrypto.createHash("sha256").update(thread).digest("hex").slice(0, 40);
  pi.registerMcpServer("t3os", {
    command: "/usr/bin/python3",
    args: [desktop],
    // T3OS reads its stdio session key from this variable. Scope it to the server.
    env: { CLAUDE_CODE_SESSION_ID: key },
    exposure: "direct",
  });

  // Pi can start Bash with a socket for stdin. Bash then skips BASH_ENV.
  // Use the same per-command lookup as T3OS's Claude session hook. The key
  // contains only safe characters and the assignments last for one builtin.
  pi.on("tool_call", (event) => {
    if (event.toolName === "bash" && typeof event.input.command === "string") {
      event.input.command = `T3OS_AGENT=claude CLAUDE_CODE_SESSION_ID=${key} source ${lookup}\n${event.input.command}`;
    }
  });
  const guide = NodeFS.readFileSync(manifest, "utf8");
  pi.on("before_agent_start", ({ systemPrompt }) => ({
    systemPrompt:
      systemPrompt + "\n\n" + guide + "\nIn Pi, call mcp__t3os__screen_info for screen_info.",
  }));
}
