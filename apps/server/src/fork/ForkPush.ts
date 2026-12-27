/**
 * Keeps the notifications on the owner's phones in line with the threads. After each event it
 * compares a thread's news with what every phone was told, and sends the difference, so neither a
 * restart nor a failed try loses or repeats anything.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- a short name for a text, as in the rest of the server
import * as NodeCrypto from "node:crypto";
import type { AuthSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ForkPushAnswerContent,
  type ForkPushAnswerResult,
  ForkPushMessage,
  type ForkPushPhone,
  type ForkPushTestResult,
} from "@t3tools/contracts/fork/push";
import type { ForkWait } from "@t3tools/contracts/fork/waits";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";
import { atUpcomingTime, upcomingTime } from "@t3tools/shared/fork/upcomingTime";
import { waitNames, type WaitWords } from "@t3tools/shared/fork/waitText";
import { Quiescence } from "@t3tools/shared/Quiescence";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkFirebase from "./ForkFirebase.ts";
import * as ForkWaits from "./ForkWaits.ts";
import * as pushAnswers from "./pushAnswers.ts";
import * as pushBox from "./pushBox.ts";
import * as pushNews from "./pushNews.ts";
import * as pushPhones from "./pushPhones.ts";
import { type PushText, pushText } from "./pushText.ts";

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** One command writes several events in a row. This pause makes one look out of them. */
const SETTLE_MS = 100;
/** A machine that slept, or a changed clock, moves a due time, so the worker never sleeps longer. */
const LONGEST_SLEEP_MS = 30 * SECOND_MS;
/** Pauses after Google could not be reached or did not take a message. */
const TRY_AGAIN_MS = [5, 15, 60, 300, 600].map((seconds) => seconds * SECOND_MS);
/** A text that keeps changing, such as the time of the next try, updates no more often. */
const UPDATE_PAUSE_MS = MINUTE_MS;
/** All threads of an account stop together. The first one makes the sound. */
const SAME_REASON_MS = 10 * MINUTE_MS;
/** Longer than any news stays news. */
const FORGET_TOLD_MS = 60 * DAY_MS;
const ANSWERS_KEPT = 200;

class ForkPushStoreError extends Schema.TaggedError<ForkPushStoreError>()("ForkPushStoreError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "This machine could not read its threads or save the phone.";
  }
}

export class ForkPush extends Context.Service<
  ForkPush,
  {
    /** Answers whether this machine can send. The phone hears of what happens from now on. */
    readonly register: (
      sessionId: AuthSessionId,
      phone: ForkPushPhone,
    ) => Effect.Effect<
      { readonly ready: boolean },
      ForkFirebase.ForkFirebaseError | ForkPushStoreError
    >;
    readonly unregister: (deviceId: string) => Effect.Effect<void, ForkPushStoreError>;
    readonly test: (
      deviceId: string,
    ) => Effect.Effect<ForkPushTestResult, ForkFirebase.ForkFirebaseError | ForkPushStoreError>;
    /** Null: no phone with this id and key gets notifications from here. */
    readonly answer: (input: {
      readonly deviceId: string;
      readonly box: string;
    }) => Effect.Effect<ForkPushAnswerResult | null>;
  }
>()("t3/fork/ForkPush") {}

/** What a phone was told about a thread last. */
interface Told {
  readonly deviceId: string;
  readonly newsId: string;
  /** A short name of the text that it shows. Empty: it shows nothing. */
  readonly digest: string;
  readonly at: number;
}

const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(ForkPushMessage));
const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(ForkPushAnswerContent));

const digestOf = (text: PushText) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(text)).digest("base64").slice(0, 16);

const canBeNews = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type.startsWith("runtime-request.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "plan.updated" ||
  event.type === "provider-thread.updated" ||
  (event.type === "turn-item.updated" && turnItemCanChangeUserWait(event.payload));

/** How long the phone's service keeps the news for a phone that is off. */
const keepSeconds = (staleAt: number, now: number) =>
  Math.min(Math.max(Math.round((staleAt - now) / SECOND_MS), 60), 28 * 24 * 60 * 60);

/** The reason that several threads can stop for at once. */
const reasonOf = (news: pushNews.ThreadNews) =>
  news.kind === "stop" ? `${news.wait.reason}:${news.wait.instanceId ?? ""}` : null;

/** Whether the zone is one that this machine knows. */
function isTimeZone(timeZone: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone }).format(0) !== "";
  } catch {
    return false;
  }
}

const make = Effect.gen(function* () {
  const sql = yield* ForkDatabase.ForkDatabase;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const sessions = yield* SessionStore.SessionStore;
  const firebase = yield* ForkFirebase.ForkFirebase;
  const waits = yield* ForkWaits.ForkWaits;
  const quiescence = yield* Quiescence;
  const phones = yield* pushPhones.make;
  const { newsOf, questionsOf } = yield* pushNews.make;
  const { act } = yield* pushAnswers.make(questionsOf);

  let waiting: ReadonlyArray<ForkWait> = [];
  /** Threads to look at in the next round. */
  const touched = new Set<ThreadId>();
  /** When a thread needs another look without an event. */
  const lookAt = new Map<ThreadId, number>();
  /** When a phone last made a sound for a reason that several threads share. */
  const soundAt = new Map<string, number>();
  let failures = 0;
  let pausedUntil = 0;
  const wake = yield* Queue.sliding<void>(1);
  /** The worker and a phone that registers take turns. */
  const turn = yield* Semaphore.make(1);

  const nowMillis = Effect.map(DateTime.now, DateTime.toEpochMillis);
  const touch = (threadIds: Iterable<ThreadId>) =>
    Effect.suspend(() => {
      for (const threadId of threadIds) touched.add(threadId);
      return Queue.offer(wake, undefined);
    });
  const touchAll = Effect.gen(function* () {
    if ((yield* phones.get).length === 0) return;
    yield* touch((yield* projections.listActiveShellIndex()).map(({ id }) => id));
  });

  const toldOf = (threadId: ThreadId) => sql<Told>`
    SELECT device_id AS "deviceId", news_id AS "newsId", digest, at FROM push_told
    WHERE thread_id = ${threadId}
  `;
  const remember = (threadId: ThreadId, { deviceId, newsId, digest, at }: Told) => sql`
    INSERT INTO push_told (device_id, thread_id, news_id, digest, at)
    VALUES (${deviceId}, ${threadId}, ${newsId}, ${digest}, ${at})
    ON CONFLICT (device_id, thread_id)
    DO UPDATE SET news_id = excluded.news_id, digest = excluded.digest, at = excluded.at
  `;
  const newsFor = Effect.fnUntraced(function* (threadId: ThreadId, told: ReadonlyArray<Told>) {
    const own = waiting.filter((wait) => wait.threadId === threadId);
    return yield* newsOf(
      threadId,
      own,
      told.map(({ newsId }) => newsId),
    );
  });

  const forget = Effect.fnUntraced(function* (deviceId: string) {
    yield* phones.forget(deviceId);
    yield* sql`DELETE FROM push_told WHERE device_id = ${deviceId}`;
  });

  const deliver = Effect.fnUntraced(function* (
    phone: pushPhones.Phone,
    message: ForkPushMessage,
    how: { readonly urgent: boolean; readonly keepSeconds: number },
  ) {
    const text = yield* Effect.orDie(encodeMessage(message));
    const machine = yield* environment.getEnvironmentId;
    const result = yield* firebase.send({
      token: phone.token,
      data: { machine, box: pushBox.seal(phone.key, "to-phone", text) },
      ...how,
    });
    failures = 0;
    if (result === "gone") yield* forget(phone.deviceId);
    return result;
  });

  const wordsFor = Effect.fnUntraced(function* (
    { hour12, timeZone: zone }: pushPhones.Phone,
    model: string,
  ) {
    const now = yield* nowMillis;
    const timeZone = isTimeZone(zone) ? zone : "UTC";
    const clock = {
      timeZone,
      time: (iso: string) =>
        DateTime.formatIntl(
          DateTime.makeUnsafe(iso),
          new Intl.DateTimeFormat(hour12 ? "en-US" : "en-GB", {
            hour: hour12 ? "numeric" : "2-digit",
            minute: "2-digit",
            hour12,
            timeZone,
          }),
        ),
    };
    const accounts = yield* registry.getProviders;
    return {
      time: (iso) => upcomingTime(iso, now, clock),
      at: (iso) => atUpcomingTime(iso, now, clock),
      ...waitNames(accounts, model, ({ displayName, instanceId }) => displayName ?? instanceId),
    } satisfies WaitWords;
  });

  /** Brings one phone in line with the thread's news. Answers when it needs another look. */
  const tellPhone = Effect.fnUntraced(function* (
    threadId: ThreadId,
    phone: pushPhones.Phone,
    told: Told | undefined,
    found: pushNews.ThreadNews | null,
  ) {
    const now = yield* nowMillis;
    const { deviceId } = phone;
    const news = found?.kind === "finished" && !phone.finished ? null : found;
    const at = Math.max(now, (told?.at ?? 0) + 1);
    const isShown = told !== undefined && told.digest !== "";
    const isTold = told !== undefined && told.newsId === news?.id;
    const isStale = news !== null && news.staleAt <= now;

    if (news === null || news.readyAt > now || (isStale && !isTold)) {
      if (isShown && !isTold) {
        if (now < pausedUntil) return pausedUntil;
        const message = { type: "clear", threadId, at } as const;
        yield* deliver(phone, message, { urgent: false, keepSeconds: DAY_MS / SECOND_MS });
        yield* remember(threadId, { ...told, digest: "", at });
      }
      if (news === null) return Infinity;
      if (!isStale) return news.readyAt;
      yield* remember(threadId, { deviceId, newsId: news.id, digest: "", at });
      return Infinity;
    }

    // The owner knows it already, and took it away or saw it. Errors come back with each try.
    const comesBack = news.kind === "stop" && news.wait.reason === "temporaryError";
    if (isTold && !isShown && !comesBack) return Infinity;
    const text = pushText(news, yield* wordsFor(phone, news.thread.modelSelection.model));
    const digest = digestOf(text);
    if (isTold && told.digest === digest) return Infinity;
    if (isTold && told.at + UPDATE_PAUSE_MS > now) return told.at + UPDATE_PAUSE_MS;
    if (now < pausedUntil) return pausedUntil;

    const reason = reasonOf(news);
    const reasonKey = `${deviceId}:${reason}`;
    const soundedBefore =
      reason !== null && now - (soundAt.get(reasonKey) ?? -Infinity) < SAME_REASON_MS;
    const silent = isTold || news.kind === "late" || soundedBefore;
    const message = { type: "show", threadId, at, alertId: news.id, silent, ...text } as const;
    yield* deliver(phone, message, {
      urgent: !isTold,
      keepSeconds: keepSeconds(news.staleAt, now),
    });
    yield* remember(threadId, { deviceId, newsId: news.id, digest, at });
    if (!silent && reason !== null) soundAt.set(reasonKey, now);
    return Infinity;
  });

  const tell = Effect.fn("ForkPush.tell")(
    function* (threadId: ThreadId) {
      const told = yield* toldOf(threadId);
      const news = yield* newsFor(threadId, told);
      let next = Infinity;
      for (const phone of yield* phones.get) {
        const before = told.find(({ deviceId }) => deviceId === phone.deviceId);
        next = Math.min(next, yield* tellPhone(threadId, phone, before, news));
      }
      if (next < Infinity) lookAt.set(threadId, next);
    },
    (effect, threadId) =>
      Effect.catchCause(effect, (cause) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("fork.notification-failed", { threadId, cause });
          const pause = TRY_AGAIN_MS[Math.min(failures, TRY_AGAIN_MS.length - 1)]!;
          failures += 1;
          pausedUntil = (yield* nowMillis) + pause;
          lookAt.set(threadId, pausedUntil);
        }),
      ),
  );

  /** A phone that was signed out hears nothing more. */
  const dropSignedOut = Effect.gen(function* () {
    const active = new Set((yield* sessions.listActive()).map(({ sessionId }) => sessionId));
    for (const { deviceId, sessionId } of yield* phones.get) {
      if (!active.has(sessionId)) yield* forget(deviceId);
    }
  });

  const round = Effect.gen(function* () {
    const now = yield* nowMillis;
    for (const [threadId, at] of lookAt) if (at <= now) touched.add(threadId);
    if (touched.size > 0 && (yield* phones.get).length > 0) yield* dropSignedOut;
    const threadIds = [...touched];
    touched.clear();
    if ((yield* phones.get).length === 0) return lookAt.clear();
    for (const threadId of threadIds) {
      lookAt.delete(threadId);
      yield* tell(threadId);
    }
  }).pipe(
    turn.withPermits(1),
    Effect.catchCause((cause) => Effect.logWarning("fork.notifications-failed", { cause })),
  );

  const run = Effect.gen(function* () {
    const now = yield* nowMillis;
    const pause = Math.min(Math.max(Math.min(...lookAt.values()) - now, 0), LONGEST_SLEEP_MS);
    const event = yield* quiescence.waiting(Effect.timeoutOption(Queue.take(wake), pause));
    if (Option.isSome(event)) yield* quiescence.waiting(Effect.sleep(SETTLE_MS));
    yield* round;
  }).pipe(Effect.forever, quiescence.busy);

  const follow = Effect.gen(function* () {
    yield* sql`DELETE FROM push_told WHERE at < ${(yield* nowMillis) - FORGET_TOLD_MS}`;
    yield* waits.changes.pipe(
      Stream.runForEach((present) =>
        Effect.suspend(() => {
          const changed = [...waiting, ...present].map(({ threadId }) => threadId);
          waiting = present;
          return touch(changed);
        }),
      ),
      Effect.forkScoped,
    );
    yield* touchAll;
    yield* Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      canBeNews(event) ? touch([event.threadId]) : Effect.void,
    );
  }).pipe(
    Effect.scoped,
    Effect.catchCause((cause) => Effect.logWarning("fork.events-lost", { cause })),
    Effect.andThen(Effect.sleep("5 seconds")),
    Effect.forever,
  );

  // Without the waits, a thread that goes on by itself would look like one that failed.
  yield* forkParked(
    Stream.runHead(waits.changes).pipe(
      Effect.tap((present) =>
        Effect.sync(() => {
          waiting = Option.getOrElse(present, () => []);
        }),
      ),
      Effect.andThen(Effect.all([follow, run], { concurrency: "unbounded", discard: true })),
    ),
  );

  const storeError = Effect.mapError((cause: unknown) => new ForkPushStoreError({ cause }));

  /** What a phone could already know from the app is no news for it. */
  const passOver = Effect.fnUntraced(function* (deviceId: string) {
    const now = yield* nowMillis;
    for (const { id: threadId } of yield* projections.listActiveShellIndex()) {
      const news = yield* newsFor(threadId, []);
      if (news === null || news.readyAt > now) continue;
      yield* remember(threadId, { deviceId, newsId: news.id, digest: "", at: now });
    }
  });

  const register = Effect.fn("ForkPush.register")(function* (
    sessionId: AuthSessionId,
    phone: ForkPushPhone,
  ) {
    if (!(yield* firebase.ready)) return { ready: false };
    const known = (yield* phones.get).find(({ deviceId }) => deviceId === phone.deviceId);
    yield* Effect.gen(function* () {
      if (known === undefined) yield* passOver(phone.deviceId);
      yield* phones.save({ ...phone, sessionId });
    }).pipe(turn.withPermits(1), storeError);
    if (known !== undefined && known.finished !== phone.finished) yield* storeError(touchAll);
    return { ready: true };
  });

  const test = Effect.fn("ForkPush.test")(function* (deviceId: string) {
    if (!(yield* firebase.ready)) return { result: "notSetUp" } satisfies ForkPushTestResult;
    const phone = (yield* phones.get).find((entry) => entry.deviceId === deviceId);
    if (phone === undefined) return { result: "unknownPhone" } satisfies ForkPushTestResult;
    const result = yield* deliver(phone, { type: "test" }, { urgent: true, keepSeconds: 60 }).pipe(
      Effect.mapError((cause) =>
        cause._tag === "ForkFirebaseError" ? cause : new ForkPushStoreError({ cause }),
      ),
    );
    return { result: result === "gone" ? "unknownPhone" : "sent" } satisfies ForkPushTestResult;
  });

  const answers = new Map<string, ForkPushAnswerResult>();
  /** A phone that got no reply posts its answer again, and must not act twice. */
  const oneAtATime = yield* Semaphore.make(1);

  const answerOf = Effect.fnUntraced(function* (
    phone: pushPhones.Phone,
    content: ForkPushAnswerContent,
  ) {
    switch (content.type) {
      case "token":
        yield* phones.save({ ...phone, token: content.token });
        return { refusal: null };
      case "sendAgain":
        yield* sql`
          UPDATE push_told SET news_id = '' WHERE device_id = ${phone.deviceId} AND digest <> ''
        `;
        yield* touchAll;
        return { refusal: null };
      case "act": {
        const before = answers.get(content.id);
        if (before !== undefined) return before;
        const result = { refusal: yield* act(content) };
        answers.set(content.id, result);
        const oldest = answers.keys().next().value;
        if (answers.size > ANSWERS_KEPT && oldest !== undefined) answers.delete(oldest);
        yield* touch([content.threadId]);
        return result;
      }
    }
  }, oneAtATime.withPermits(1));

  const answer = Effect.fn("ForkPush.answer")(
    function* ({ deviceId, box }: { readonly deviceId: string; readonly box: string }) {
      const phone = (yield* phones.get).find((entry) => entry.deviceId === deviceId);
      if (phone === undefined) return null;
      const text = pushBox.open(phone.key, "to-server", box);
      if (text === null) return null;
      const active = yield* sessions.listActive();
      if (!active.some(({ sessionId }) => sessionId === phone.sessionId)) return null;
      const content = decodeAnswer(text);
      if (Option.isNone(content)) {
        return { refusal: "This machine is too old or too new for the app." };
      }
      return yield* answerOf(phone, content.value);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("fork.notification-answer-failed", { cause }).pipe(
        Effect.as({ refusal: "It did not work. The server's log says why." }),
      ),
    ),
  );

  const unregister = Effect.fn("ForkPush.unregister")(
    function* (deviceId: string) {
      yield* forget(deviceId);
    },
    turn.withPermits(1),
    storeError,
  );

  return ForkPush.of({
    register,
    unregister,
    test,
    answer,
  });
});

export const layer = Layer.effect(ForkPush, make);
