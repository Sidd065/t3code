// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- plain callbacks of the apps' own stores, outside an Effect runtime
/**
 * A device's side of `fork/texts.ts`. Another device's text comes in place of the one here, but
 * never over something that is being typed. When both changed out of touch, the later one stays.
 * These rules come from agentc's `textSync.ts`.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  FORK_TEXT_MAX_LENGTH,
  type ForkText,
  type ForkTextKind,
  type ForkTextWriteInput,
} from "@t3tools/contracts/fork/texts";

import { parseScopedThreadKey, scopedThreadKey } from "../environment/scoped.ts";

const SEND_AFTER_MS = 600;
const SEND_AGAIN_AFTER_MS = 30_000;
const SAVE_AFTER_MS = 300;

/** Where the app keeps the message that is being written in each thread. */
export interface UnsentMessages {
  readonly threads: () => ReadonlyArray<ScopedThreadRef>;
  readonly read: (thread: ScopedThreadRef) => string;
  readonly show: (thread: ScopedThreadRef, text: string) => void;
  /** Tells of each change of a text, whoever made it. */
  readonly subscribe: (listener: (thread: ScopedThreadRef) => void) => () => void;
}

export interface TextSyncInput {
  readonly unsent: UnsentMessages;
  readonly storage: { readonly saved: string | null; readonly save: (json: string) => void };
  /** Null when the server was not reached or refused. */
  readonly write: (
    environmentId: EnvironmentId,
    input: ForkTextWriteInput,
  ) => Promise<ForkText | null>;
  /** False for a machine that was removed. Its texts go from this device and nowhere else. */
  readonly isKnown: (environmentId: EnvironmentId) => boolean;
  readonly onNotes: (notes: ReadonlyMap<string, string>) => void;
}

interface TextRef extends ScopedThreadRef {
  readonly kind: ForkTextKind;
}

interface Entry {
  /** Only of a note. The app itself keeps the unsent message. */
  readonly text?: string;
  /** What this device and the server had in common last. */
  readonly common?: Pick<ForkText, "text" | "at">;
  /** When it was changed here since then. */
  readonly changedAt?: number;
}

interface Saved {
  /** The newest time that each machine told, so that it does not tell the same again. */
  readonly since: Readonly<Record<string, string>>;
  readonly entries: Readonly<Record<string, Entry>>;
}

const NOTHING: Entry = {};

const idOf = ({ kind, environmentId, threadId }: TextRef) =>
  `${kind} ${scopedThreadKey({ environmentId, threadId })}`;

function refOf(id: string): TextRef | null {
  const thread = parseScopedThreadKey(id.slice(id.indexOf(" ") + 1));
  return thread && { kind: id.startsWith("note ") ? "note" : "unsent", ...thread };
}

function parse(json: string | null): Saved {
  try {
    const saved = JSON.parse(json ?? "null") as Partial<Saved> | null;
    return { since: saved?.since ?? {}, entries: saved?.entries ?? {} };
  } catch {
    return { since: {}, entries: {} };
  }
}

export type TextSync = ReturnType<typeof createTextSync>;

export function createTextSync({ unsent, storage, write, isKnown, onNotes }: TextSyncInput) {
  const saved = parse(storage.saved);
  const since = new Map(Object.entries(saved.since));
  const entries = new Map(Object.entries(saved.entries));
  /** What is being typed here. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const sending = new Set<string>();
  /** What did not reach its server, though it can be the server that refused. */
  const failed = new Set<EnvironmentId>();
  let failedTimer: ReturnType<typeof setTimeout> | undefined;
  let isRunning = false;

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    storage.save(
      JSON.stringify({
        since: Object.fromEntries(since),
        entries: Object.fromEntries(entries),
      } satisfies Saved),
    );
  };
  const saveSoon = () => {
    saveTimer ??= setTimeout(save, SAVE_AFTER_MS);
  };

  const read = (ref: TextRef) =>
    ref.kind === "unsent" ? unsent.read(ref) : (entries.get(idOf(ref))?.text ?? "");

  const showNotes = () =>
    onNotes(
      new Map(
        [...entries].flatMap(([id, { text }]) => (text ? [[id.slice("note ".length), text]] : [])),
      ),
    );

  const keep = (ref: TextRef, entry: Entry) => {
    const text = ref.kind === "unsent" ? unsent.read(ref) : entry.text;
    const isOver = !text && !entry.common?.text && entry.changedAt === undefined;
    if (isOver) entries.delete(idOf(ref));
    else entries.set(idOf(ref), entry);
    saveSoon();
  };

  /** The answer to a write can come after the news of a later one. */
  const isOld = (ref: TextRef, { at }: ForkText) =>
    at !== null && at <= (entries.get(idOf(ref))?.common?.at ?? "");

  /** A message that is gone without being emptied here is a loss of the app, not a change. */
  const isChanged = (ref: TextRef) => {
    const { common, changedAt } = entries.get(idOf(ref)) ?? NOTHING;
    const text = read(ref);
    return text !== (common?.text ?? "") && (text !== "" || changedAt !== undefined);
  };

  const agree = (ref: TextRef, { text, at }: ForkText) => {
    const { changedAt, ...entry } = entries.get(idOf(ref)) ?? NOTHING;
    keep(ref, {
      ...entry,
      common: { text, at },
      ...(changedAt === undefined || read(ref) === text ? {} : { changedAt }),
    });
  };

  const show = (ref: TextRef, text: string) => {
    if (ref.kind === "unsent") return unsent.show(ref, text);
    keep(ref, { ...entries.get(idOf(ref)), text });
    showNotes();
  };

  const wait = (ref: TextRef, pause: number) => {
    const id = idOf(ref);
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => void send(ref), pause),
    );
  };

  /** The server has another text than the one it had in common with this device. */
  const hear = (ref: TextRef, kept: ForkText) => {
    if (isOld(ref, kept)) return;
    const id = idOf(ref);
    const { changedAt = 0 } = entries.get(id) ?? NOTHING;
    const isTyping = timers.has(id) || sending.has(id);
    const isLater = kept.text === "" || Date.parse(kept.at ?? "") <= changedAt;
    const staysHere = isChanged(ref) && (isTyping || isLater);
    agree(ref, kept);
    if (!staysHere && read(ref) !== kept.text) {
      show(ref, kept.text);
      // The text here lost against a later one, and is no change any more.
      agree(ref, kept);
    }
  };

  async function send(ref: TextRef): Promise<void> {
    const id = idOf(ref);
    clearTimeout(timers.get(id));
    timers.delete(id);
    // One at a time. What was typed meanwhile goes when this one is through.
    if (sending.has(id) || !isChanged(ref)) return;
    const { environmentId, threadId, kind } = ref;
    const text = read(ref);
    if (text.length > FORK_TEXT_MAX_LENGTH) return;
    sending.add(id);
    const over = entries.get(id)?.common?.at ?? null;
    const kept = await write(environmentId, { threadId, kind, text, over });
    sending.delete(id);
    if (!isRunning) return;
    if (kept === null) {
      failed.add(environmentId);
      failedTimer ??= setTimeout(() => {
        failedTimer = undefined;
        const again = [...failed];
        failed.clear();
        again.forEach(sendChanged);
      }, SEND_AGAIN_AFTER_MS);
      return;
    }
    if (kept.text !== text && read(ref) === text) hear(ref, kept);
    else if (!isOld(ref, kept)) agree(ref, kept);
    if (!timers.has(id) && isChanged(ref)) wait(ref, SEND_AFTER_MS);
  }

  const edited = (ref: TextRef) => {
    if (!isKnown(ref.environmentId)) return;
    const id = idOf(ref);
    const text = read(ref);
    const { changedAt: _before, ...entry } = entries.get(id) ?? NOTHING;
    if (text === (entry.common?.text ?? "")) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      return keep(ref, entry);
    }
    keep(ref, { ...entry, changedAt: Date.now() });
    wait(ref, text === "" ? 0 : SEND_AFTER_MS);
  };

  const refsOf = (environmentId: EnvironmentId) => {
    const ids = new Set(entries.keys());
    for (const thread of unsent.threads()) ids.add(idOf({ kind: "unsent", ...thread }));
    return [...ids].flatMap((id) => {
      const ref = refOf(id);
      return ref?.environmentId === environmentId ? [ref] : [];
    });
  };

  const sendChanged = (environmentId: EnvironmentId) => {
    for (const ref of refsOf(environmentId)) {
      const id = idOf(ref);
      if (!timers.has(id) && !sending.has(id) && isChanged(ref)) void send(ref);
    }
  };

  return {
    start: () => {
      isRunning = true;
      showNotes();
      const stop = unsent.subscribe((thread) => edited({ kind: "unsent", ...thread }));
      return () => {
        isRunning = false;
        stop();
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
        clearTimeout(failedTimer);
        if (saveTimer !== undefined) save();
      };
    },
    since: (environmentId: EnvironmentId) => since.get(environmentId) ?? null,
    /** What the server told: at each new connection, and at each change by any device. */
    heard: (environmentId: EnvironmentId, texts: ReadonlyArray<ForkText>) => {
      for (const kept of texts) {
        hear({ environmentId, threadId: kept.threadId, kind: kept.kind }, kept);
        if (kept.at !== null) since.set(environmentId, kept.at);
      }
      sendChanged(environmentId);
      for (const ref of refsOf(environmentId)) {
        const { common, changedAt } = entries.get(idOf(ref)) ?? NOTHING;
        if (common?.text && changedAt === undefined && read(ref) === "") show(ref, common.text);
      }
      saveSoon();
    },
    setNote: (thread: ScopedThreadRef, text: string) => {
      const ref: TextRef = { kind: "note", ...thread };
      show(ref, text);
      edited(ref);
    },
    /** When the thread's unsent message was changed last, on any device. */
    unsentAt: (thread: ScopedThreadRef) => {
      const { common, changedAt } = entries.get(idOf({ kind: "unsent", ...thread })) ?? NOTHING;
      return changedAt ?? (Date.parse(common?.at ?? "") || 0);
    },
    /** Sends and saves what still waits a moment, because the app can be gone the next. */
    flush: () => {
      for (const id of timers.keys()) {
        const ref = refOf(id);
        if (ref !== null) void send(ref);
      }
      if (saveTimer !== undefined) save();
    },
    /** The device does not have this machine any more. */
    forget: (environmentId: EnvironmentId) => {
      for (const ref of refsOf(environmentId)) {
        const id = idOf(ref);
        clearTimeout(timers.get(id));
        timers.delete(id);
        entries.delete(id);
      }
      since.delete(environmentId);
      failed.delete(environmentId);
      showNotes();
      saveSoon();
    },
  };
}
