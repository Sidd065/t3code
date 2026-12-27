/** The phones that get notifications. Their keys let anybody answer for them, so they are secrets. */
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { ForkPushPhone } from "@t3tools/contracts/fork/push";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const SECRET = "fork-phones";

const Phone = Schema.Struct({
  ...ForkPushPhone.fields,
  /** The sign-in that the phone registered with. Its end is the end of the notifications. */
  sessionId: AuthSessionId,
});
export type Phone = typeof Phone.Type;
type Phones = ReadonlyArray<Phone>;

const PhonesJson = Schema.fromJsonString(Schema.Array(Phone));
const decodePhones = Schema.decodeUnknownEffect(PhonesJson);
const encodePhones = Schema.encodeEffect(PhonesJson);

export class PushPhonesError extends Schema.TaggedError<PushPhonesError>()("PushPhonesError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "This machine could not save the phone.";
  }
}

export const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const lock = yield* Semaphore.make(1);
  const stored = yield* secrets.get(SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed<Phones>([]),
        onSome: (bytes) => decodePhones(new TextDecoder().decode(bytes)),
      }),
    ),
    // The phones register again when they connect, so nothing is lost for long.
    Effect.catch((cause) =>
      Effect.logError("fork.phones-unreadable", { cause }).pipe(Effect.as<Phones>([])),
    ),
  );
  const current = yield* SubscriptionRef.make(stored);

  const modify = Effect.fnUntraced(
    function* (change: (phones: Phones) => Phones) {
      const next = change(yield* SubscriptionRef.get(current));
      const json = yield* encodePhones(next);
      yield* secrets.set(SECRET, new TextEncoder().encode(json));
      yield* SubscriptionRef.set(current, next);
    },
    lock.withPermits(1),
    Effect.mapError((cause) => new PushPhonesError({ cause })),
  );

  return {
    get: SubscriptionRef.get(current),
    save: (phone: Phone) =>
      modify((phones) => [...phones.filter(({ deviceId }) => deviceId !== phone.deviceId), phone]),
    forget: (gone: string) =>
      modify((phones) => phones.filter(({ deviceId }) => deviceId !== gone)),
  } as const;
});
