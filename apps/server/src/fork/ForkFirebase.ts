/**
 * Sends to the app on a phone through Firebase Cloud Messaging, because nothing else wakes an app
 * that Android closed. The machine needs the key of a Firebase service account for it.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- signs with the RSA key that Google gives out
import * as NodeCrypto from "node:crypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const KEY_SECRET = "fork-firebase";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const TOKEN_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
/** A token that ends this soon is not worth a try. */
const TOKEN_MARGIN_MS = 5 * 60_000;

export class ForkFirebaseError extends Schema.TaggedError<ForkFirebaseError>()(
  "ForkFirebaseError",
  { problem: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return `Notifications do not work on this machine: ${this.problem}`;
  }
}

export interface FirebaseMessage {
  readonly token: string;
  readonly data: Readonly<Record<string, string>>;
  /** Wakes a sleeping phone. The others come when it wakes up anyway. */
  readonly urgent: boolean;
  /** How long Google keeps it for a phone that is off. */
  readonly keepSeconds: number;
}

export class ForkFirebase extends Context.Service<
  ForkFirebase,
  {
    /** Whether this machine has a key to send with. */
    readonly ready: Effect.Effect<boolean, ForkFirebaseError>;
    /** `gone`: nothing reaches this token any more. `refused`: Google will never take this message. */
    readonly send: (
      message: FirebaseMessage,
    ) => Effect.Effect<"sent" | "gone" | "refused", ForkFirebaseError>;
  }
>()("t3/fork/ForkFirebase") {}

const ServiceAccount = Schema.Struct({
  project_id: Schema.String,
  client_email: Schema.String,
  private_key: Schema.String,
});
type ServiceAccount = typeof ServiceAccount.Type;
const decodeServiceAccount = Schema.decodeUnknownEffect(Schema.fromJsonString(ServiceAccount));

const readAccess = HttpClientResponse.schemaBodyJson(
  Schema.Struct({ access_token: Schema.String, expires_in: Schema.Number }),
);
const readFailure = HttpClientResponse.schemaBodyJson(
  Schema.Struct({
    error: Schema.Struct({
      status: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      details: Schema.optionalKey(
        Schema.Array(Schema.Struct({ errorCode: Schema.optionalKey(Schema.String) })),
      ),
    }),
  }),
);

/** The app was removed, its data was deleted, or it belongs to another Firebase project. */
const GONE_CODES = new Set(["UNREGISTERED", "SENDER_ID_MISMATCH"]);

const encodeSegment = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Says that the service account asks for a token, signed with its key. */
function signRequest({ client_email, private_key }: ServiceAccount, now: number): string {
  const iat = Math.floor(now / 1000);
  const claims = { iss: client_email, scope: TOKEN_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const content = `${encodeSegment({ alg: "RS256", typ: "JWT" })}.${encodeSegment(claims)}`;
  const signature = NodeCrypto.sign("RSA-SHA256", Buffer.from(content), private_key);
  return `${content}.${signature.toString("base64url")}`;
}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = yield* HttpClient.HttpClient;
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const lock = yield* Semaphore.make(1);
  const agentcKey = path.join(
    env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config"),
    "agentc",
    "firebase-service-account.json",
  );
  let access: { readonly token: string; readonly until: number } | undefined;

  /** agentc sent through Firebase as well, so a machine that had it keeps its key. */
  const takeOverKey = Effect.gen(function* () {
    if (!(yield* fs.exists(agentcKey))) return Option.none<Uint8Array>();
    const bytes = yield* fs.readFile(agentcKey);
    yield* secrets.set(KEY_SECRET, bytes);
    return Option.some(bytes);
  });

  const account = Effect.gen(function* () {
    const stored = yield* secrets.get(KEY_SECRET);
    const bytes = Option.isSome(stored) ? stored : yield* takeOverKey;
    if (Option.isNone(bytes)) return null;
    return yield* decodeServiceAccount(new TextDecoder().decode(bytes.value));
  }).pipe(
    Effect.mapError(
      (cause) => new ForkFirebaseError({ problem: "its Firebase key cannot be read.", cause }),
    ),
  );

  const accessFor = Effect.fnUntraced(function* (owner: ServiceAccount) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (access !== undefined && access.until > now) return access.token;
    const assertion = yield* Effect.try({
      try: () => signRequest(owner, now),
      catch: (cause) =>
        new ForkFirebaseError({ problem: "its Firebase key is not a valid key.", cause }),
    });
    const { access_token: token, expires_in: seconds } = yield* HttpClientRequest.post(
      TOKEN_URL,
    ).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      HttpClient.filterStatusOk(client).execute,
      Effect.flatMap(readAccess),
      Effect.timeout("15 seconds"),
      Effect.mapError(
        (cause) => new ForkFirebaseError({ problem: "Google did not accept its key.", cause }),
      ),
    );
    access = { token, until: now + seconds * 1000 - TOKEN_MARGIN_MS };
    return token;
  }, lock.withPermits(1));

  const post = Effect.fnUntraced(
    function* (owner: ServiceAccount, message: FirebaseMessage) {
      const request = HttpClientRequest.post(
        `https://fcm.googleapis.com/v1/projects/${owner.project_id}/messages:send`,
      ).pipe(HttpClientRequest.bearerToken(yield* accessFor(owner)));
      const { token, data, urgent, keepSeconds } = message;
      const android = { priority: urgent ? "HIGH" : "NORMAL", ttl: `${keepSeconds}s` };
      const body = yield* HttpClientRequest.bodyJson(request, {
        message: { token, data, android },
      });
      return yield* client.execute(body).pipe(Effect.timeout("15 seconds"));
    },
    Effect.catchTags({
      HttpBodyError: (cause) =>
        new ForkFirebaseError({ problem: "the notification could not be written.", cause }),
      HttpClientError: (cause) =>
        new ForkFirebaseError({ problem: "Google could not be reached.", cause }),
      TimeoutError: (cause) =>
        new ForkFirebaseError({ problem: "Google did not answer in time.", cause }),
    }),
  );

  const send = Effect.fn("ForkFirebase.send")(function* (message: FirebaseMessage) {
    const owner = yield* account;
    if (owner === null) return yield* new ForkFirebaseError({ problem: "it has no Firebase key." });
    let response = yield* post(owner, message);
    if (response.status === 401) {
      access = undefined;
      response = yield* post(owner, message);
    }
    if (response.status < 300) return "sent";
    const failure = yield* readFailure(response).pipe(
      Effect.map(({ error }) => error),
      Effect.orElseSucceed(() => null),
    );
    const code = failure?.details?.find(({ errorCode }) => errorCode !== undefined)?.errorCode;
    if (code !== undefined && GONE_CODES.has(code)) return "gone";
    const reason = failure?.message ?? `status ${response.status}`;
    if (response.status === 400) {
      yield* Effect.logWarning("fork.notification-refused", { reason });
      return /registration token/i.test(reason) ? "gone" : "refused";
    }
    return yield* new ForkFirebaseError({ problem: `Google refused to send: ${reason}` });
  });

  return ForkFirebase.of({ ready: Effect.map(account, (found) => found !== null), send });
});

export const layer = Layer.effect(ForkFirebase, make);
