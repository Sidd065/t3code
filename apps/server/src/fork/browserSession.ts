/** A browser stays signed in to a machine's own page while it is used at least once a month. */
import type { AuthSessionState } from "@t3tools/contracts/auth";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as SessionStore from "../auth/SessionStore.ts";

const LIFETIME = Duration.days(30);
/** Written to the database at most once a day. */
const STEP = Duration.days(1);

export const keepBrowserSignedIn = Effect.fn("fork.keepBrowserSignedIn")(function* (
  sessions: SessionStore.SessionStore["Service"],
  state: AuthSessionState,
) {
  if (!state.authenticated || state.sessionMethod !== "browser-session-cookie") return state;
  const { sessionId } = state;
  if (sessionId === undefined) return state;
  const expiresAt = yield* sessions
    .extend(sessionId, DateTime.addDuration(yield* DateTime.now, LIFETIME), STEP)
    .pipe(
      Effect.catch((cause) =>
        Effect.as(
          Effect.logWarning("Could not keep a browser signed in", { cause }),
          Option.none<DateTime.Utc>(),
        ),
      ),
    );
  return Option.match(expiresAt, {
    onNone: () => state,
    onSome: (until) => ({ ...state, expiresAt: until }),
  });
});
