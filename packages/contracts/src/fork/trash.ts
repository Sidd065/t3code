/** Threads that a person deleted, as long as they can come back. */
import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId } from "../baseSchemas.ts";

/** So long a deleted thread can come back. */
export const FORK_TRASH_DAYS = 30;

export const ForkDeletedThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  projectId: ProjectId,
  deletedAt: IsoDateTime,
  /** From then on nobody can bring it back. */
  endsAt: IsoDateTime,
  /** It goes back to the archive. */
  wasArchived: Schema.Boolean,
});
export type ForkDeletedThread = typeof ForkDeletedThread.Type;

export const ForkDeletedThreadsInput = Schema.Struct({ threadIds: Schema.Array(ThreadId) });
export type ForkDeletedThreadsInput = typeof ForkDeletedThreadsInput.Type;
