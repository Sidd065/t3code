/** Stopping one background command of an agent, while everything else in the thread goes on. */
import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "../baseSchemas.ts";

export const ForkCommandStopInput = Schema.Struct({
  threadId: ThreadId,
  /** As in the thread's list of background work. */
  taskId: TrimmedNonEmptyString,
});
export type ForkCommandStopInput = typeof ForkCommandStopInput.Type;
