/** What a stopped thread waits for, in words, and what the owner can do about it. */
import type { ForkWaitCategory, ForkWaitMinutes } from "@t3tools/contracts/fork/settings";
import type { ForkWait, ForkWaitActInput, ForkWaitReason } from "@t3tools/contracts/fork/waits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

/** The settings for how long a thread waits: what stopped it, and what happens then. */
export const WAIT_SETTINGS = {
  accountUsedUp: {
    title: "Account used up",
    outcome: "Then the thread continues with the next account that has room.",
  },
  backgroundCommand: {
    title: "Command still running in the background",
    outcome:
      "When a thread leaves its account. Then the command is ended, and the agent hears which one it was.",
  },
  agentQuestion: {
    title: "Question of the agent",
    outcome:
      "Then it continues with what it recommends, notes what it assumed, and leaves out steps that cannot be undone. You can still answer later.",
  },
  accountSignedOut: {
    title: "Token or sign-in no longer works",
    outcome: "Then the thread continues with the next account.",
  },
  planApproval: {
    title: "Plan to approve",
    outcome: "Then the plan counts as approved.",
  },
  permissionRequest: {
    title: "Permission requests",
    outcome: "Only in threads without full access.",
  },
  guestMessage: {
    title: "Message of a guest",
    outcome:
      "Then the agent gets it, if the thread runs on OpenRouter or on a server of your own. In other threads it waits for you.",
  },
} as const satisfies Record<ForkWaitCategory, object>;

export const PERMISSION_ACTIONS = [
  { value: "approve", label: "Approve" },
  { value: "reject", label: "Reject" },
] as const;

export const permissionTimeoutText = (approve: boolean, at: string) =>
  `Without an answer, this request will be ${approve ? "approved" : "rejected"} ${at}.`;

/** "At once", "After 10 min", "After 2 hours", "After 1 day" or "Never". */
export function waitTimeText(minutes: ForkWaitMinutes): string {
  if (minutes === null) return "Never";
  if (minutes === 0) return "At once";
  const [count, unit] =
    minutes % 1440 === 0
      ? [minutes / 1440, "day"]
      : minutes % 60 === 0
        ? [minutes / 60, "hour"]
        : [minutes, "min"];
  return `After ${count} ${unit}${count === 1 || unit === "min" ? "" : "s"}`;
}

export interface WaitWords {
  readonly accountName: (instanceId: ProviderInstanceId) => string;
  /** The account, with the model when that is another one than the thread has. */
  readonly selectionName: (selection: ModelSelection) => string;
  /** "14:32", or with the day when that is not today. */
  readonly time: (iso: string) => string;
  /** "at 14:32", or "on Wed at 14:32". */
  readonly at: (iso: string) => string;
}

/** Names the accounts of one machine. The model is left out while the thread keeps its own. */
export function waitNames(
  accounts: ReadonlyArray<ServerProvider>,
  model: string | null,
  nameOf: (account: ServerProvider) => string,
): Pick<WaitWords, "accountName" | "selectionName"> {
  const find = (id: ProviderInstanceId) => accounts.find(({ instanceId }) => instanceId === id);
  const accountName: WaitWords["accountName"] = (id) => {
    const account = find(id);
    return account === undefined ? id : nameOf(account);
  };
  return {
    accountName,
    selectionName: (selection) => {
      const name = accountName(selection.instanceId);
      if (selection.model === model) return name;
      const entry = find(selection.instanceId)?.models.find(({ slug }) => slug === selection.model);
      return `${name} (${entry?.name ?? selection.model})`;
    },
  };
}

export interface WaitText {
  readonly title: string;
  readonly detail: string;
}

const list = (names: ReadonlyArray<string>) =>
  names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const sentences = (...parts: ReadonlyArray<string>) => parts.filter(Boolean).join(" ");

/** What still runs in the background, and that it does not survive a change of the account. */
const endingText = (running: ReadonlyArray<string>) =>
  running.length === 0
    ? ""
    : running.length === 1
      ? `${list(running)} still runs in the background and ends then.`
      : `${list(running)} still run in the background and end then.`;

/** Why a thread does not go on by itself where one of the owner's own would. */
function guestText({ guest, step, takeOver }: ForkWait, words: WaitWords): string {
  const next = takeOver ?? (step?.type === "goOn" ? step.selection : undefined);
  return guest === true && next !== undefined
    ? `A guest's message started this turn, so it continues with ${words.selectionName(next)} only when you say so.`
    : "";
}

function leavingText(wait: ForkWait, words: WaitWords): string {
  const { goesOnAt, step, instanceId, instanceFreeAt, held, takeOver, running = [] } = wait;
  const account = instanceId === undefined ? "The account" : words.accountName(instanceId);
  const free =
    instanceFreeAt === undefined ? "" : `${account} has room again ${words.at(instanceFreeAt)}.`;
  const staysHere = step?.type === "goOn" && step.selection.instanceId === instanceId;
  const next =
    step?.type !== "goOn" || goesOnAt === null
      ? guestText(wait, words) ||
        (held === true || takeOver !== undefined
          ? "Waits for you."
          : "No other account has room, and nobody said when this one has room again.")
      : staysHere
        ? `Continues ${words.at(goesOnAt)}, when it has room again.`
        : `Continues with ${words.selectionName(step.selection)} ${words.at(goesOnAt)}.`;
  const ends = staysHere || goesOnAt === null ? "" : endingText(running);
  return sentences(next, ends, staysHere ? "" : free);
}

/** The account that stopped the thread works again, so the thread stays with it. */
const worksAgain = ({ instanceId, takeOver }: ForkWait) =>
  instanceId !== undefined && takeOver?.instanceId === instanceId;

function plainText(wait: ForkWait, words: WaitWords): WaitText {
  const { goesOnAt, step, instanceId, running = [] } = wait;
  const at = goesOnAt === null ? null : words.at(goesOnAt);
  const account = instanceId === undefined ? "The account" : words.accountName(instanceId);
  const next = step?.type === "goOn" ? words.selectionName(step.selection) : "another account";
  if (worksAgain(wait)) {
    return {
      title: `${account} ${wait.reason === "accountSignedOut" ? "is signed in" : "has room"} again`,
      detail: at === null ? guestText(wait, words) || "Waits for you." : `Continues ${at}.`,
    };
  }
  switch (wait.reason) {
    case "accountUsedUp":
      return { title: `${account} is used up`, detail: leavingText(wait, words) };
    case "accountSignedOut":
      return {
        title: `${account} is signed out`,
        detail:
          at === null
            ? guestText(wait, words) || "Waits for a new sign-in."
            : sentences(
                `Continues with ${next} ${at}.`,
                endingText(running),
                "A new sign-in on the accounts page ends the wait as well.",
              ),
      };
    case "backgroundCommand":
      return {
        title:
          running.length > 1
            ? `${running.length} commands still run in the background`
            : "A command still runs in the background",
        detail: `${list(running)}. ${
          at === null
            ? `The thread continues with ${next} after that.`
            : `${running.length > 1 ? "They end" : "It ends"} ${at}, then the thread continues with ${next}.`
        }`,
      };
    case "agentQuestion":
      return {
        title: "The agent waits for your answer",
        detail:
          at === null
            ? "It waits for you."
            : `Without one, it continues ${at} with what it recommends.`,
      };
    case "planApproval":
      return {
        title: "The plan waits for your approval",
        detail: at === null ? "It waits for you." : `It counts as approved ${at}.`,
      };
    case "permissionRequest":
      return {
        title: "The agent asks for permission",
        detail:
          at === null ? "It waits for you." : permissionTimeoutText(step?.type === "allow", at),
      };
    case "guestMessage":
      return {
        title: "A guest's message waits for you",
        detail: at === null ? "It waits for you." : `The agent gets it ${at}.`,
      };
    case "temporaryError":
      return {
        title: "An error stopped the agent",
        detail: sentences(
          at === null ? guestText(wait, words) || "Waits for you." : `Tries again ${at}.`,
          wait.attempt !== undefined && wait.attempt > 1 && wait.failingSince !== undefined
            ? `${wait.attempt} errors since ${words.time(wait.failingSince)}.`
            : "",
        ),
      };
    case "move":
      return { title: `Moves to ${next}`, detail: "As soon as this turn ends." };
  }
}

export function waitText(wait: ForkWait, words: WaitWords): WaitText {
  const { title, detail } = plainText(wait, words);
  return wait.refusal === undefined
    ? { title, detail }
    : { title, detail: `${detail} The last try did not work: ${wait.refusal}` };
}

/** Stops where another account can help, so the owner can also pick one. */
export const WAITS_WITH_ACCOUNT_CHOICE: ReadonlySet<ForkWaitReason> = new Set([
  "accountUsedUp",
  "accountSignedOut",
  "backgroundCommand",
  "temporaryError",
]);

export interface WaitButton {
  readonly label: string;
  /** `takeBack` ends a move that did not happen yet. */
  readonly action: ForkWaitActInput["action"] | { readonly type: "takeBack" };
  readonly isMain?: true;
}

function holdButton(
  { reason, step, held, goesOnAt, instanceId, instanceFreeAt }: ForkWait,
  { accountName }: Pick<WaitWords, "accountName">,
): ReadonlyArray<WaitButton> {
  if (held === true) return [{ label: "Don't wait", action: { type: "release" } }];
  if (goesOnAt === null) return [];
  if (reason !== "accountUsedUp" || instanceId === undefined || instanceFreeAt === undefined) {
    return [{ label: "Wait for me", action: { type: "hold" } }];
  }
  // A used-up account goes on at its own reset, held or not.
  return step?.type === "goOn" && step.selection.instanceId === instanceId
    ? []
    : [{ label: `Wait for ${accountName(instanceId)}`, action: { type: "hold" } }];
}

/** The buttons of a stopped thread, the main one first. A question has its own card. */
export function waitButtons(
  wait: ForkWait,
  words: Pick<WaitWords, "accountName" | "selectionName">,
): ReadonlyArray<WaitButton> {
  const { reason, takeOver, running = [] } = wait;
  const stays = holdButton(wait, words);
  switch (reason) {
    case "accountUsedUp":
    case "accountSignedOut": {
      if (takeOver === undefined) return stays;
      const label = `Continue with ${words.selectionName(takeOver)}`;
      const others: ReadonlyArray<WaitButton> = worksAgain(wait)
        ? []
        : [{ label: "For all threads", action: { type: "goOnNow", everyThread: true } }];
      return [{ label, action: { type: "goOnNow" }, isMain: true }, ...others, ...stays];
    }
    case "backgroundCommand":
      return [
        {
          label: running.length > 1 ? "End them and continue" : "End it and continue",
          action: { type: "goOnNow" },
          isMain: true,
        },
        ...stays,
      ];
    case "temporaryError":
      return [{ label: "Try now", action: { type: "goOnNow" }, isMain: true }, ...stays];
    case "planApproval":
      return [{ label: "Implement now", action: { type: "goOnNow" }, isMain: true }, ...stays];
    case "move":
      return [{ label: "Take back", action: { type: "takeBack" } }];
    case "agentQuestion":
    case "permissionRequest":
    case "guestMessage":
      return stays;
  }
}
