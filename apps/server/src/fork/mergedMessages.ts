import * as DateTime from "effect/DateTime";

import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";

/** A message is in both lists at about the same time, unless it had to wait. */
const NEAR_MS = 10 * 60_000;

/** The two can write the same message with other spaces and line ends. */
export const wordsOf = (text: string) => text.trim().replace(/\s+/g, " ");

export const inOrder = (messages: ReadonlyArray<ImportedHistoryMessage>) =>
  [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

interface Entry {
  readonly message: ImportedHistoryMessage;
  readonly words: string;
  readonly at: number;
}
const entryOf = (message: ImportedHistoryMessage): Entry => ({
  message,
  words: wordsOf(message.text),
  at: Date.parse(message.createdAt),
});
const isNear = (one: Entry, other: Entry) => Math.abs(one.at - other.at) < NEAR_MS;

/**
 * What the agent's own file has, with what only agentc has: messages from before the file begins, and
 * those that never got through.
 */
export function mergedMessages(
  own: ReadonlyArray<ImportedHistoryMessage>,
  theirs: ReadonlyArray<ImportedHistoryMessage>,
): ReadonlyArray<ImportedHistoryMessage> {
  const entries = own.map(entryOf);
  // Both end alike, and only the file can lack its beginning, so the last ones belong together.
  const backwards = theirs.map(entryOf).reverse();
  const places = new Map<Entry, Entry>();
  const taken = new Set<Entry>();
  const pair = (belong: (entry: Entry, other: Entry) => boolean) => {
    for (const other of backwards) {
      if (places.has(other)) continue;
      const place = entries.findLast(
        (entry) =>
          entry.message.role === other.message.role && !taken.has(entry) && belong(entry, other),
      );
      if (place === undefined) continue;
      places.set(other, place);
      taken.add(place);
    }
  };
  pair((entry, other) => entry.words === other.words && isNear(entry, other));
  pair((entry, other) => entry.words === other.words);
  // The agent can have got more around it, such as the path of a picture.
  pair((entry, other) => isNear(entry, other) && entry.words.includes(other.words));

  const added: Array<ImportedHistoryMessage> = [];
  const files = new Map<Entry, Pick<ImportedHistoryMessage, "attachments">>();
  let next = Infinity;
  for (const other of backwards) {
    const { message } = other;
    const place = places.get(other);
    // agentc has all in the right order, but gave an answer that it read once more the time of that moment.
    const at =
      message.role === "user"
        ? Math.max(other.at, place?.at ?? 0)
        : Math.min(place?.at ?? other.at, next);
    next = Math.min(next, at);
    if (place === undefined) {
      added.push({ ...message, createdAt: DateTime.formatIso(DateTime.makeUnsafe(at)) });
    } else if (message.attachments) {
      files.set(place, { attachments: message.attachments });
    }
  }
  const kept = entries.map((entry) => ({ ...entry.message, ...files.get(entry) }));
  return inOrder([...added.reverse(), ...kept]);
}
