import { CLAUDE_TITLE_PREAMBLE, CODEX_TITLE_PREAMBLE } from "../project/AgentSessionScanner.ts";
import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";
import type { HistoryDriver } from "./transcriptFiles.ts";

/** What a program told the agent in the person's name. T3 Code's own lists lack these. */
const TOLD =
  /^(?:\s*(?:<(agentc-note|turn_aborted|agent-message)\b[^>]*>[\s\S]*?<\/\1>|# Handoff context from previous thread[\s\S]*The user's next message follows\.\s*---))+/;

/** What agentc put before a message that somebody sent through a share link. */
const GUEST =
  /^\[This message is from (.+?), who was given a link to this conversation by its owner\. It is not from the owner\.\]\s*/;

/** A message from another Claude session on the machine. */
const PEER =
  /^<cross-session-message\b[^>]*?\bfrom-name="([^"]*)"[^>]*>\s*([\s\S]*?)\s*<\/cross-session-message>$/;

/** Claude Code writes this itself when it goes on after a stop. */
const FILLER = "No response requested.";

export const fromGuest = (name: string, text: string) =>
  `From ${name}, through a share link:\n\n${text}`;

/** The messages as the person and the agent wrote them, without what a program put in between. */
export const spokenMessages = (
  driver: HistoryDriver,
  messages: ReadonlyArray<ImportedHistoryMessage>,
): ReadonlyArray<ImportedHistoryMessage> =>
  messages.flatMap((message) => {
    if (message.role !== "user") return message.text.trim() === FILLER ? [] : message;
    const text = message.text
      .replace(TOLD, "")
      .replace(driver === "codex" ? CODEX_TITLE_PREAMBLE : CLAUDE_TITLE_PREAMBLE, "")
      .trim()
      .replace(GUEST, (_, name: string) => fromGuest(name, ""))
      .replace(PEER, "From “$1”, another Claude session:\n\n$2");
    return text === "" ? [] : { ...message, text };
  });
