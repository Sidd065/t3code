/**
 * Gives guests who see only messages other ids than the thread has. The real ones tell which
 * provider and which tools the agent works with. All that the guest gets passes here last, so no
 * part of the server has to think of it.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- thousands of ids in one answer, each without an effect
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as GuestShareService from "../guest/GuestShareService.ts";
import { NO_ACCOUNT } from "./messagesOnly.ts";

type Service = GuestShareService.GuestShareService["Service"];

const ID_LENGTH = 22;
/** The page finds the message with the answer to a question by this name. */
const ANSWER = "async-answer:";
/** The page compares it with the link in its address. */
const SHARE = "shareId";
/** Keys and values in there are names that the agent gave its questions. */
const SPOKEN: ReadonlySet<string> = new Set(["questions", "questionTextById", "answers"]);

const isId = (key: string) => /^id$|(?:Id|Ids|Cursor)$/.test(key) && key !== SHARE;
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

export function withOtherIds(service: Service, secret: string): Service {
  /** What the guest may send back, by the name that the guest knows. */
  const real = new Map<string, string>();

  const rename = (id: string): string => {
    if (id === NO_ACCOUNT) return id;
    if (id.startsWith(ANSWER)) return `${ANSWER}${rename(id.slice(ANSWER.length))}`;
    const hash = NodeCrypto.createHmac("sha256", secret).update(id).digest("base64url");
    // Some ids have to start with a letter.
    const name = `x${hash.slice(0, ID_LENGTH - 1)}`;
    real.set(name, id);
    return name;
  };
  const renamed = (value: unknown, key: string): unknown => {
    if (typeof value === "string") return isId(key) ? rename(value) : value;
    if (Array.isArray(value)) return value.map((entry) => renamed(entry, key));
    if (!isRecord(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        SPOKEN.has(name) ? entry : renamed(entry, name),
      ]),
    );
  };
  const withNames = <Answer>(answer: Answer): Answer => renamed(answer, "") as Answer;

  const unavailable = new GuestShareService.GuestShareAccessError({ reason: "unavailable" });
  const realId = (name: string): Effect.Effect<string, GuestShareService.GuestShareAccessError> => {
    const id = real.get(name);
    return id === undefined ? Effect.fail(unavailable) : Effect.succeed(id);
  };
  return {
    ...service,
    stream: (session, options) =>
      Effect.map(service.stream(session, options), Stream.map(withNames)),
    history: (session, cursor, options) =>
      realId(cursor).pipe(
        Effect.flatMap((id) => service.history(session, id, options)),
        Effect.map(withNames),
      ),
    attachment: (session, name) =>
      Effect.flatMap(realId(name), (id) => service.attachment(session, id)),
    // The page asks for these only on rows that the link does not show.
    item: () => Effect.fail(unavailable),
    render: () => Effect.fail(unavailable),
    commandOutput: () => Effect.fail(unavailable),
  };
}
