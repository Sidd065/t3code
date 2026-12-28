/** What the apps say about the links that show a thread, so that every device uses the same words. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkShare,
  ForkShareCreateInput,
  ForkShareRights,
  ForkShares,
  ForkShareShows,
} from "@t3tools/contracts/fork/shares";

import type { ForkMachine, SharingMachine } from "./machines.ts";

/** The feature level of a server that knows share links. */
export const SHARES_LEVEL = 2;

const HOUR = 60;
const DAY = 24 * HOUR;

/** What the owner picks for a new link. */
export type NewShare = Omit<ForkShareCreateInput, "threadId">;

export const NEW_SHARE: NewShare = {
  label: "",
  rights: "read",
  shows: "messages",
  minutes: 7 * DAY,
};

interface Choice {
  readonly label: string;
  readonly detail: string;
}

export const SHARE_RIGHTS: Readonly<Record<ForkShareRights, Choice>> = {
  read: { label: "Read", detail: "They see the thread, also while the agent works." },
  ask: { label: "Read and write", detail: "What they write waits until you send it." },
  direct: {
    label: "Read and write without approval",
    detail: "What they write goes straight to the agent.",
  },
};

export const DIRECT_NEEDS = "Only in threads that run on OpenRouter or on a server of your own.";

export const directWarning = (machine: string) =>
  `Anyone with this link can have the agent do anything on ${machine}, and nobody asks you.`;

export const SHARE_SHOWS: Readonly<Record<ForkShareShows, Choice>> = {
  messages: {
    label: "Messages only",
    detail: "What you and the agent wrote, with pictures.",
  },
  everything: {
    label: "Everything",
    detail: "Also commands, changed files and what the agent thinks.",
  },
};

export const SHARE_TIMES: ReadonlyArray<{
  readonly label: string;
  readonly minutes: number | null;
}> = [
  { label: "1 hour", minutes: HOUR },
  { label: "1 day", minutes: DAY },
  { label: "7 days", minutes: 7 * DAY },
  { label: "30 days", minutes: 30 * DAY },
  { label: "Until you revoke it", minutes: null },
];

/** "12m left", "23h left", "6d left", as T3 Code says it of its pairing links, in one line. */
export function shareTimeLeft(expiresAt: string, now: number): string {
  const minutes = Math.max(1, Math.round((Date.parse(expiresAt) - now) / 60_000));
  const left = (count: number, unit: string) => `${Math.round(count)}${unit}\u00A0left`;
  if (minutes < HOUR) return left(minutes, "m");
  return minutes < 2 * DAY ? left(minutes / HOUR, "h") : left(minutes / DAY, "d");
}

export const shareName = ({ label }: ForkShare) => (label === "" ? "Link without a name" : label);

/** What the link allows, and for how long. */
export const shareTerms = ({ rights, shows, expiresAt }: ForkShare, now: number) =>
  [
    SHARE_RIGHTS[rights].label,
    SHARE_SHOWS[shows].label,
    expiresAt === null ? "No end" : shareTimeLeft(expiresAt, now),
  ].join(" · ");

/** Who has the thread open, or had it open last. */
export function shareVisitors({ guests }: ForkShare, ago: (iso: string) => string): string {
  const present = new Set(guests.flatMap(({ name, isOpen }) => (isOpen ? [name] : [])));
  if (present.size > 0) return `Open now: ${[...present].join(", ")}`;
  const [last] = [...guests].sort((a, b) => Date.parse(b.seenAt) - Date.parse(a.seenAt));
  return last === undefined ? "Not opened yet" : `Last open: ${last.name}, ${ago(last.seenAt)}`;
}

/** What is asked before a link ends that somebody has opened. */
export const revokeQuestion = (link: ForkShare) => ({
  title: `Revoke "${shareName(link)}"?`,
  message: "Nobody can open the thread with it any more. Open pages close at once.",
});

/** Why nothing can be done about the links of a thread, or null. */
export function sharingProblem(
  machine: Pick<ForkMachine, "label" | "online"> | undefined,
  shares: ForkShares | null,
): string | null {
  if (machine === undefined || !machine.online) {
    return "The machine of this thread is not connected, so its links are not known.";
  }
  return shares !== null && shares.host === null
    ? `Nobody could open a link, because ${machine.label} has no address for guests.`
    : null;
}

export const NO_LINKS = "No link leads to this thread.";

/** What the list of all links says about itself. */
export const SHARED_LINKS_LIST = {
  title: "Shared links",
  detail: "Threads that people without the app can open.",
  empty: "No thread is shared. You share one from its menu.",
  unknown: (machine: string) => `${machine} is not connected, so its links are not known.`,
};

/** What the sign of a shared thread stands for. */
export function sharedText(links: ReadonlyArray<ForkShare>): string {
  const open = links.flatMap(({ guests }) => guests).filter(({ isOpen }) => isOpen).length;
  if (open === 0) return "Shared";
  return `Shared · open in ${open} ${open === 1 ? "browser" : "browsers"}`;
}

const newerFirst = (a: ForkShare, b: ForkShare) =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt);

export const linksOfThread = (shares: ForkShares | null, threadId: ThreadId) =>
  (shares?.links ?? []).filter((link) => link.threadId === threadId).sort(newerFirst);

/** The links of several machines in one list. */
export const sharedLinks = (machines: ReadonlyArray<SharingMachine>) =>
  machines
    .flatMap((machine) => (machine.shares?.links ?? []).map((link) => ({ machine, link })))
    .sort((a, b) => newerFirst(a.link, b.link));
