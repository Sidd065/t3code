/** The rules of share links, for the server, the apps and the page that a guest sees. */
import { GuestShareId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkShareRights } from "@t3tools/contracts/fork/shares";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";

const LETTERS = { read: "r", ask: "a", direct: "d" } as const satisfies Record<
  ForkShareRights,
  string
>;
const RIGHTS = Object.keys(LETTERS) as ReadonlyArray<ForkShareRights>;

/**
 * An id starts with a letter for the link's rights, so that the page knows them before the guest
 * has joined. The ids of T3 Code's own links are one letter shorter.
 */
export const shareId = (rights: ForkShareRights, random: string): GuestShareId =>
  GuestShareId.make(`${LETTERS[rights]}${random}`);

/** Null for any other id, such as that of an old link of T3 Code. */
export const rightsOfShareId = (id: string): ForkShareRights | null =>
  /^.[\w-]{22}$/.test(id)
    ? (RIGHTS.find((rights) => id.startsWith(LETTERS[rights])) ?? null)
    : null;

/** A link without an end has this one, because T3 Code's own ones always have an end. */
export const SHARE_WITHOUT_END = "9999-12-31T23:59:59.999Z";

const MAILBOX = "fork-mailbox:";

/**
 * The messages of all guests wait on the thread in a share of T3 Code that no link leads to. So
 * its clients show them, and files and settled threads need no care of their own.
 */
export const mailboxId = (threadId: ThreadId): GuestShareId =>
  GuestShareId.make(`${MAILBOX}${threadId}`);
export const isMailbox = ({ id }: Pick<ThreadGuestShare, "id">): boolean => id.startsWith(MAILBOX);

/**
 * The services that Pi knows by itself, without OpenRouter. Many of them are plans that only their
 * owner may use. A service with another name is a server of one's own, so `fork/check.sh` compares
 * this list with the installed Pi.
 */
const PI_SERVICES: ReadonlySet<string> = new Set([
  "amazon-bedrock",
  "ant-ling",
  "anthropic",
  "azure",
  "baseten",
  "cerebras",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "deepseek",
  "fireworks",
  "github-copilot",
  "google",
  "google-ai-ultra",
  "google-vertex",
  "groq",
  "huggingface",
  "kimi-coding",
  "meta",
  "minimax",
  "minimax-cn",
  "mistral",
  "moonshotai",
  "moonshotai-cn",
  "nvidia",
  "openai",
  "openai-codex",
  "opencode",
  "opencode-go",
  "qwen-token-plan",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual",
  "qwen-token-plan-individual-cn",
  "radius",
  "together",
  "typesafe",
  "vercel-ai-gateway",
  "xai",
  "xiaomi",
  "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn",
  "xiaomi-token-plan-sgp",
  "zai",
  "zai-coding-cn",
]);

/**
 * What a guest wrote, for showing it to others. A picture would load from wherever the guest says,
 * and tell them who reads the message and when. So it becomes a link.
 */
export const withoutPictures = (text: string): string =>
  /\][([:]/.test(text) ? text.replaceAll("![", "[") : text;

/** Whether an account with this driver pays for the model by use, or is the owner's own server. */
export function isOpenToGuests(driver: string | undefined, model: string): boolean {
  // Pi names a model after its service, and falls back on one of its own choice without a name.
  const service = model.slice(0, Math.max(model.indexOf("/"), 0));
  return driver === "pi" && service !== "" && !PI_SERVICES.has(service);
}

/** Whether guests may reach the agent without the owner: on OpenRouter and on own servers. */
export const guestsMayReach = (
  accounts: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">>,
  { instanceId, model }: ModelSelection,
): boolean =>
  isOpenToGuests(accounts.find((account) => account.instanceId === instanceId)?.driver, model);
