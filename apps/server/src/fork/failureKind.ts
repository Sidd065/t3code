import {
  type OrchestrationV2ProviderFailure,
  WORKSPACE_MISSING_ERROR_CODE,
} from "@t3tools/contracts/orchestrationV2";

/** What helps a thread whose turn failed. */
export type FailureKind =
  /** Another account, or the reset of this one. */
  | "usedUp"
  /** Another account, or a new sign-in. */
  | "signedOut"
  /** The same turn, a little later. */
  | "temporary"
  /** Perhaps the same turn a little later, so it gets a few tries. */
  | "unclear"
  /** Only a person. */
  | "permanent";

/** Codes of Codex and of T3 Code, and the reasons for which Claude Code ends a turn. */
const KIND_BY_CODE: Readonly<Record<string, FailureKind>> = {
  usageLimitExceeded: "usedUp",
  billing_error: "usedUp",
  unauthorized: "signedOut",
  serverOverloaded: "temporary",
  internalServerError: "temporary",
  httpConnectionFailed: "temporary",
  responseStreamConnectionFailed: "temporary",
  responseStreamDisconnected: "temporary",
  responseTooManyFailedAttempts: "temporary",
  badRequest: "permanent",
  contextWindowExceeded: "permanent",
  sandboxError: "permanent",
  blocking_limit: "permanent",
  prompt_too_long: "permanent",
  rapid_refill_breaker: "permanent",
  image_error: "permanent",
  budget_exhausted: "permanent",
  structured_output_retry_exhausted: "permanent",
  tool_deferred_unavailable: "permanent",
  error_max_turns: "permanent",
  error_max_budget_usd: "permanent",
  error_max_structured_output_retries: "permanent",
  [WORKSPACE_MISSING_ERROR_CODE]: "permanent",
};

function kindOfStatus(status: number): FailureKind {
  switch (status) {
    case 401:
    case 403:
      return "signedOut";
    case 402:
      return "usedUp";
    case 408:
    case 409:
    case 425:
    case 429:
      return "temporary";
    default:
      return status >= 500 ? "temporary" : "permanent";
  }
}

/** Adapters give the status as `api_error_529`; Pi and gateways put it in front of their text. */
const STATUS_CODE = /^(?:api_error_|http_)?([45]\d\d)$/;
const STATUS_TEXT = /^(?:[\w ]{1,20}: )?(?:API Error:? |HTTP |Error:? )?\(?([45]\d\d)\b/i;

const SIGNED_OUT_TEXT =
  /could not authenticate|not logged in|(?:sign|log) in again|invalid (?:api key|authentication|bearer token)|token (?:has )?(?:expired|been revoked)|no auth credentials/i;
const TEMPORARY_TEXT =
  /overloaded|internal server error|bad gateway|service unavailable|gateway time-?out|temporarily unavailable|connection (?:error|reset|refused|closed|lost|timed out)|socket hang up|fetch failed|network (?:error|is unreachable)|request timed out|ECONN\w+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|stream disconnected|process exited/i;

export function failureKind(failure: OrchestrationV2ProviderFailure): FailureKind {
  if (failure.class === "usage_limit") return "usedUp";
  if (failure.class === "transport_error") return "temporary";
  if (failure.class === "validation_error" || failure.class === "permission_error") {
    return "permanent";
  }
  const code = failure.code ?? "";
  const status = STATUS_CODE.exec(code)?.[1] ?? STATUS_TEXT.exec(failure.message)?.[1];
  if (status !== undefined) return kindOfStatus(Number(status));
  const known = KIND_BY_CODE[code];
  if (known !== undefined) return known;
  if (SIGNED_OUT_TEXT.test(failure.message)) return "signedOut";
  if (failure.retryable === true || TEMPORARY_TEXT.test(failure.message)) return "temporary";
  return failure.retryable === false ? "permanent" : "unclear";
}

/** Pauses before the first tries after an error. Every later try waits as long as the last one. */
const RETRY_PAUSES_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000] as const;
export const retryPause = (attempt: number): number =>
  RETRY_PAUSES_MS[Math.min(attempt, RETRY_PAUSES_MS.length) - 1] ?? RETRY_PAUSES_MS[0];

/** An unclear error that comes back this often in a row is not one that passes. */
export const UNCLEAR_TRIES = 3;
