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
  /** Was written and got no answer yet, so the server may have it. */
  readonly unanswered?: string;
  /** The common text is another device's. It gets the field once the message here is out. */
  readonly isNext?: true;
}

const NOTHING: Entry = {};

const lastChange = ({ common, changedAt }: Entry) =>
  changedAt ?? (Date.parse(common?.at ?? "") || 0);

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
  /** What goes to its server in a moment. */
  const timers = new Map<
    string,
    { readonly timer: ReturnType<typeof setTimeout>; readonly isTyping: boolean }
  >();
  /** What was sent, until its answer or the news of it is here. */
  const onItsWay = new Map<string, { readonly text: string }>();
  /** Messages that go out by themselves. Nothing takes their place, and no other device gets them. */
  let held: ReadonlyMap<string, TextRef> = new Map();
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
    const { common, changedAt, unanswered } = entries.get(idOf(ref)) ?? NOTHING;
    const isCommon = read(ref) === (common?.text ?? "") && unanswered === undefined;
    // Without a change here, another text than the common one is an older one that the app saved.
    return !isCommon && (!common || changedAt !== undefined);
  };

  const agree = (ref: TextRef, { text, at }: Pick<ForkText, "text" | "at">) => {
    const id = idOf(ref);
    const {
      changedAt,
      unanswered: _answered,
      isNext: _seen,
      ...entry
    } = entries.get(id) ?? NOTHING;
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

  const take = (ref: TextRef, kept: Pick<ForkText, "text" | "at">) => {
    agree(ref, kept);
    onItsWay.delete(idOf(ref));
    show(ref, kept.text);
    // The text that stood here is no change any more.
    agree(ref, kept);
  };

  const stopWaiting = (id: string) => {
    clearTimeout(timers.get(id)?.timer);
    timers.delete(id);
  };

  const wait = (ref: TextRef, pause: number, isTyping = false) => {
    const id = idOf(ref);
    stopWaiting(id);
    timers.set(id, { timer: setTimeout(() => void send(ref), pause), isTyping });
  };

  /** The server has another text than the one it had in common with this device. */
  const hear = (ref: TextRef, kept: ForkText) => {
    if (isOld(ref, kept)) return;
    const id = idOf(ref);
    if (onItsWay.get(id)?.text === kept.text) {
      onItsWay.delete(id);
      return agree(ref, kept);
    }
    const entry = entries.get(id) ?? NOTHING;
    const here = read(ref);
    if (kept.text === here || kept.text === entry.unanswered) return agree(ref, kept);
    if (kept.text !== "" && (held.has(id) || entry.isNext)) {
      const { text, at } = kept;
      return keep(ref, { common: { text, at }, changedAt: lastChange(entry), isNext: true });
    }
    const isLater =
      kept.text === "" || Date.parse(kept.typedAt ?? kept.at ?? "") <= (entry.changedAt ?? 0);
    // A field was emptied of the text that stood in it, not of one that nobody saw here.
    const staysHere =
      here !== "" &&
      (entry.changedAt !== undefined || isChanged(ref)) &&
      (timers.get(id)?.isTyping || isLater);
    if (staysHere) agree(ref, kept);
    else take(ref, kept);
  };

  async function send(ref: TextRef): Promise<void> {
    const id = idOf(ref);
    stopWaiting(id);
    // One at a time. What was typed meanwhile goes when this one is through.
    if (onItsWay.has(id) || held.has(id) || !isChanged(ref)) return;
    const { environmentId, threadId, kind } = ref;
    const sent = { text: read(ref) };
    const entry = entries.get(id) ?? NOTHING;
    const { common, changedAt } = entry;
    if (common && entry.isNext) {
      if (sent.text === "") take(ref, common);
      return;
    }
    if (sent.text.length > FORK_TEXT_MAX_LENGTH) return;
    onItsWay.set(id, sent);
    // The first one without an answer counts. Those after it did not even leave.
    keep(ref, { unanswered: sent.text, ...entry });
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
    const { unanswered: _answered, ...answered } = entries.get(id) ?? NOTHING;
    keep(ref, answered);
    if (!timers.has(id) && isChanged(ref)) wait(ref, SEND_AFTER_MS);
  }

  const edited = (ref: TextRef) => {
    if (isRemoved(ref.environmentId)) return;
    const id = idOf(ref);
    const text = read(ref);
    const entry = entries.get(id) ?? NOTHING;
    const isOpen = onItsWay.has(id) || entry.unanswered !== undefined;
    if (text === (entry.common?.text ?? "") && !isOpen) {
      stopWaiting(id);
      const { changedAt: _before, isNext: _seen, ...settled } = entry;
      return keep(ref, settled);
    }
    keep(ref, { ...entry, changedAt: Date.now() });
    if (text !== "") return wait(ref, SEND_AFTER_MS, true);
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
        for (const id of timers.keys()) stopWaiting(id);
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
    /** A message that is not held any more is out, or is an unsent one like others again. */
    setHeld: (threads: ReadonlyArray<ScopedThreadRef>) => {
      const before = held;
      held = new Map(
        threads.map((thread): [string, TextRef] => {
          const ref: TextRef = { kind: "unsent", ...thread };
          return [idOf(ref), ref];
        }),
      );
      // A moment later, because the field of a message that is out is emptied after this.
      for (const [id, ref] of before) if (!held.has(id) && !timers.has(id)) wait(ref, 0);
    },
    setNote: (thread: ScopedThreadRef, text: string) => {
      const ref: TextRef = { kind: "note", ...thread };
      show(ref, text);
      edited(ref);
    },
    /** When the thread's unsent message was changed last, on any device. */
    unsentAt: (thread: ScopedThreadRef) =>
      lastChange(entries.get(idOf({ kind: "unsent", ...thread })) ?? NOTHING),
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
        stopWaiting(id);
        entries.delete(id);
      }
      since.delete(environmentId);
      failed.delete(environmentId);
      showNotes();
      saveSoon();
    },
  };
}
