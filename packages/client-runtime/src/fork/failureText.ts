import type * as Cause from "effect/Cause";

import { isLostTransportCause } from "../rpc/client.ts";
import { atomCommandFailureMessage } from "../state/runtime.ts";

/** Why a call failed. When a break cut it off, the error itself only speaks of fibers. */
export const failureText = (result: { readonly cause: Cause.Cause<unknown> }) =>
  isLostTransportCause(result.cause)
    ? "The connection broke before the machine answered."
    : atomCommandFailureMessage(result);
