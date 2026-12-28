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

/** What a device keeps over a restart. */
export interface SavedTexts {
  /** The newest time that each machine told, so that it does not tell the same again. */
  readonly since: Readonly<Record<string, string>>;
  readonly entries: Readonly<Record<string, Entry>>;
}

export interface TextStorage {
  readonly saved: Partial<SavedTexts> | null;
  readonly save: (texts: SavedTexts) => void;
}

export interface TextSyncInput {
  readonly unsent: UnsentMessages;
  /** Null when the server was not reached or refused. */
  readonly write: (
    environmentId: EnvironmentId,
    input: ForkTextWriteInput,
  ) => Promise<ForkText | null>;
  /** The texts of a removed machine go from this device and nowhere else. */
  readonly isRemoved: (environmentId: EnvironmentId) => boolean;
  /** Of each thread that has one, by its scoped key. */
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

const NOTHING: Entry = {};

const idOf = ({ kind, environmentId, threadId }: TextRef) =>
  `${kind} ${scopedThreadKey({ environmentId, threadId })}`;

function refOf(id: string): TextRef | null {
  const thread = parseScopedThreadKey(id.slice(id.indexOf(" ") + 1));
  return thread && { kind: id.startsWith("note ") ? "note" : "unsent", ...thread };
}

export type TextSync = ReturnType<typeof createTextSync>;

export function createTextSync({ unsent, write, isRemoved, onNotes }: TextSyncInput) {
  let storage: TextStorage | undefined;
  const since = new Map<string, string>();
  const entries = new Map<string, Entry>();
  /** What is being typed here. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What was sent, until its answer or the news of it is here. */
  const onItsWay = new Map<string, { readonly text: string }>();
  /** What did not reach its server, though it can be the server that refused. */
  const failed = new Set<EnvironmentId>();
  let failedTimer: ReturnType<typeof setTimeout> | undefined;
  let isRunning = false;

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    storage?.save({ since: Object.fromEntries(since), entries: Object.fromEntries(entries) });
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

  const isChanged = (ref: TextRef) => {
    const { common, changedAt } = entries.get(idOf(ref)) ?? NOTHING;
    // Without a change here, another text than the common one is an older one that the app saved.
    return read(ref) !== (common?.text ?? "") && (!common || changedAt !== undefined);
  };

  const agree = (ref: TextRef, { text, at }: ForkText) => {
    const id = idOf(ref);
    const { changedAt, ...entry } = entries.get(id) ?? NOTHING;
    // While another text is on its way, this one is a change even if it is the common one.
    const isSettled = read(ref) === text && !onItsWay.has(id);
    keep(ref, {
      ...entry,
      common: { text, at },
      ...(changedAt === undefined || isSettled ? {} : { changedAt }),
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
    if (onItsWay.get(id)?.text === kept.text) {
      onItsWay.delete(id);
      return agree(ref, kept);
    }
    const { changedAt } = entries.get(id) ?? NOTHING;
    // Emptied here, it was most often sent, and that says nothing about a text that came later.
    const keptAt = (read(ref) === "" ? undefined : kept.typedAt) ?? kept.at ?? "";
    const isLater = kept.text === "" || Date.parse(keptAt) <= (changedAt ?? 0);
    const staysHere = (changedAt !== undefined || isChanged(ref)) && (timers.has(id) || isLater);
    agree(ref, kept);
    if (!staysHere && read(ref) !== kept.text) {
      onItsWay.delete(id);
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
    if (onItsWay.has(id) || !isChanged(ref)) return;
    const { environmentId, threadId, kind } = ref;
    const sent = { text: read(ref) };
    if (sent.text.length > FORK_TEXT_MAX_LENGTH) return;
    onItsWay.set(id, sent);
    const { common, changedAt } = entries.get(id) ?? NOTHING;
    const kept = await write(environmentId, {
      threadId,
      kind,
      text: sent.text,
      over: common?.at ?? null,
      ...(changedAt === undefined ? {} : { typedAt: new Date(changedAt).toISOString() }),
    });
    const isFirstNews = onItsWay.get(id) === sent;
    if (isFirstNews) onItsWay.delete(id);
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
    if (isFirstNews && !isOld(ref, kept)) {
      if (kept.text === sent.text || read(ref) !== sent.text) agree(ref, kept);
      else hear(ref, kept);
    }
    if (!timers.has(id) && isChanged(ref)) wait(ref, SEND_AFTER_MS);
  }

  const edited = (ref: TextRef) => {
    if (isRemoved(ref.environmentId)) return;
    const id = idOf(ref);
    const text = read(ref);
    const { changedAt: _before, ...entry } = entries.get(id) ?? NOTHING;
    if (text === (entry.common?.text ?? "") && !onItsWay.has(id)) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      return keep(ref, entry);
    }
    keep(ref, { ...entry, changedAt: Date.now() });
    if (text !== "") return wait(ref, SEND_AFTER_MS);
    // Most often it was sent, and must not come back when the app ends now.
    save();
    wait(ref, 0);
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
      if (!timers.has(id) && isChanged(ref)) void send(ref);
    }
  };

  return {
    start: (from: TextStorage) => {
      storage = from;
      for (const [environmentId, at] of Object.entries(from.saved?.since ?? {})) {
        if (!since.has(environmentId)) since.set(environmentId, at);
      }
      for (const [id, entry] of Object.entries(from.saved?.entries ?? {})) {
        if (!entries.has(id)) entries.set(id, entry);
      }
      isRunning = true;
      showNotes();
      const stop = unsent.subscribe((thread) => edited({ kind: "unsent", ...thread }));
      for (const [id, { common, changedAt }] of entries) {
        const ref = refOf(id);
        if (ref?.kind !== "unsent" || !common || changedAt !== undefined) continue;
        if (read(ref) !== common.text) show(ref, common.text);
      }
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
