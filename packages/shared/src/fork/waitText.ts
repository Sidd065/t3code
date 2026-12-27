/** What a stopped thread waits for, in words, and what the owner can do about it. */
import type { ForkWaitCategory } from "@t3tools/contracts/fork/settings";
import type { ForkWait, ForkWaitActInput } from "@t3tools/contracts/fork/waits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

/** The settings for how long a thread waits: what stopped it, and what happens then. */
export const WAIT_SETTINGS = {
  accountUsedUp: {
    title: "Account used up",
    outcome: "Then the thread goes on with the next account that has room.",
  },
  backgroundCommand: {
    title: "Command still running in the background",
    outcome:
      "When a thread leaves its account. Then the command is ended, and the agent hears which one it was.",
  },
  agentQuestion: {
    title: "Question of the agent",
    outcome:
      "Then it goes on with what it recommends, notes what it assumed, and leaves out steps that cannot be undone. You can still answer later.",
  },
  accountSignedOut: {
    title: "Token or sign-in no longer works",
    outcome: "Then the thread goes on with the next account.",
  },
  planApproval: {
    title: "Plan to approve",
    outcome: "Then the plan counts as approved.",
  },
  permissionRequest: {
    title: "Permission to approve",
    outcome: "Only in threads without full access. Then it counts as refused.",
  },
} as const satisfies Partial<Record<ForkWaitCategory, object>>;

export interface WaitWords {
  readonly accountName: (instanceId: ProviderInstanceId) => string;
  /** The account, with the model when that is another one than the thread has. */
  readonly selectionName: (selection: ModelSelection) => string;
  /** "14:32", or with the day when that is not today. */
  readonly time: (iso: string) => string;
}

export interface WaitText {
  readonly title: string;
  readonly detail: string;
}

const list = (names: ReadonlyArray<string>) =>
  names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

function leavingText(wait: ForkWait, words: WaitWords): string {
  const { goesOnAt, step, instanceId, instanceFreeAt, held } = wait;
  const account = instanceId === undefined ? "The account" : words.accountName(instanceId);
  const free =
    instanceFreeAt === undefined
      ? ""
      : `${account} has room again at ${words.time(instanceFreeAt)}.`;
  const staysHere = step?.type === "goOn" && step.selection.instanceId === instanceId;
  const next =
    step?.type !== "goOn" || goesOnAt === null
      ? held === true
        ? "Waits for you."
        : "No other account has room, and nobody said when this one has room again."
      : staysHere
        ? `Goes on at ${words.time(goesOnAt)}, when it has room again.`
        : `Goes on with ${words.selectionName(step.selection)} at ${words.time(goesOnAt)}.`;
  return [next, staysHere ? "" : free].filter(Boolean).join(" ");
}

function plainText(wait: ForkWait, words: WaitWords): WaitText {
  const { goesOnAt, step, instanceId, running = [] } = wait;
  const at = goesOnAt === null ? null : words.time(goesOnAt);
  const account = instanceId === undefined ? "The account" : words.accountName(instanceId);
  const next = step?.type === "goOn" ? words.selectionName(step.selection) : "another account";
  switch (wait.reason) {
    case "accountUsedUp":
      return { title: `${account} is used up`, detail: leavingText(wait, words) };
    case "accountSignedOut":
      return {
        title: `The sign-in of ${account} no longer works`,
        detail:
          at === null
            ? "Waits for a new sign-in."
            : `Goes on with ${next} at ${at}. A new sign-in on the accounts page ends the wait as well.`,
      };
    case "backgroundCommand":
      return {
        title:
          running.length > 1
            ? `${running.length} commands still run in the background`
            : "A command still runs in the background",
        detail: `${list(running)}. ${
          at === null
            ? `The thread goes on with ${next} once it ends.`
            : `At ${at} it is ended, and the thread goes on with ${next}.`
        }`,
      };
    case "agentQuestion":
      return {
        title: "The agent waits for your answer",
        detail:
          at === null
            ? "It waits for you."
            : `Without one, it goes on at ${at} with what it recommends.`,
      };
    case "planApproval":
      return {
        title: "The plan waits for your approval",
        detail: at === null ? "It waits for you." : `At ${at} it counts as approved.`,
      };
    case "permissionRequest":
      return {
        title: "The agent asks for permission",
        detail: at === null ? "It waits for you." : `At ${at} it counts as refused.`,
      };
    case "guestMessage":
      return {
        title: "A guest's message waits for you",
        detail: at === null ? "It waits for you." : `At ${at} the agent gets it.`,
      };
    case "temporaryError":
      return {
        title: "An error stopped the agent",
        detail: [
          at === null ? "Waits for you." : `Tries again at ${at}.`,
          wait.attempt !== undefined && wait.attempt > 1 && wait.failingSince !== undefined
            ? `${wait.attempt} errors since ${words.time(wait.failingSince)}.`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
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

export interface WaitButton {
  readonly label: string;
  /** `takeBack` ends a move that did not happen yet. */
  readonly action: ForkWaitActInput["action"] | { readonly type: "takeBack" };
  readonly isMain?: true;
}

/** The buttons of a stopped thread, the main one first. A question has its own card. */
export function waitButtons(
  wait: ForkWait,
  words: Pick<WaitWords, "selectionName">,
): ReadonlyArray<WaitButton> {
  const { reason, step, takeOver, held, goesOnAt } = wait;
  const stays: ReadonlyArray<WaitButton> =
    held === true
      ? [{ label: "Go on by itself", action: { type: "release" } }]
      : goesOnAt === null
        ? []
        : [{ label: "Wait for me", action: { type: "hold" } }];
  switch (reason) {
    case "accountUsedUp":
    case "accountSignedOut": {
      const next = takeOver ?? (step?.type === "goOn" ? step.selection : undefined);
      if (takeOver === undefined || next === undefined) return stays;
      const label = `Go on with ${words.selectionName(next)}`;
      return [
        { label, action: { type: "goOnNow" }, isMain: true },
        { label: "Also all other threads", action: { type: "goOnNow", everyThread: true } },
        ...stays,
      ];
    }
    case "backgroundCommand":
      return [{ label: "End it and go on", action: { type: "goOnNow" }, isMain: true }, ...stays];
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
