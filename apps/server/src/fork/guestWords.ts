/** What strangers write, before the owner and the agent read it. */
import type { OrchestrationV2CreationSource } from "@t3tools/contracts/orchestrationV2";

/** Signs that nobody sees, or that turn text around. The four left out join letters and emojis. */
const UNSEEN = /[^\P{Cc}\n\t]|(?![\u200C\u200D\uFE0E\uFE0F])\p{Default_Ignorable_Code_Point}/gu;

/** The owner decides by what they see, so the agent must not get more than that. */
export const plainText = (text: string): string => text.replace(UNSEEN, "").trim();

/** The agent reads it in quotes. */
export const plainName = (name: string): string => plainText(name).replaceAll('"', "'") || "Guest";

/** What the agent reads before the guest's words. */
export const guestIntroduction = (
  name: string,
  sentFrom: OrchestrationV2CreationSource | undefined,
): string =>
  sentFrom === "server"
    ? `Message from guest "${name}", through a link that the owner shared. The owner has not read it:`
    : `Message from guest ${name}, sent by the owner:`;
