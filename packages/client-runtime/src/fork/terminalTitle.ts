import type { TerminalSummary } from "@t3tools/contracts/terminal";

/** A standalone session's random key is useful to the server, but is not a terminal name. */
export function terminalTitle(
  session: Pick<TerminalSummary, "threadId" | "terminalId" | "cwd" | "label">,
) {
  const { label, terminalId, threadId, cwd } = session;
  if (label && label !== terminalId) return label;
  if (!threadId.startsWith("fork-terminal-")) return label || terminalId;
  const folder = cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "/";
  return "Terminal · " + folder;
}
