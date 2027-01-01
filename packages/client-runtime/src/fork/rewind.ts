import type { RunAttemptId, RunId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  findProviderHandoffAtRewindBoundary,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadOutline } from "../state/models.ts";
import { findRevertCheckpoint } from "../state/threadCheckpoints.ts";

/** A visible predecessor pins a rewind through its provider turn or the first destination handoff. */
export function deriveAvailableRevertTurnCounts(projection: ThreadOutline | null) {
  const available = new Map<RunId | null, number>();
  const providerThread = projection?.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (
    !providerThread?.providerSessionId ||
    providerThread.providerInstanceId !== projection?.thread.modelSelection.instanceId
  )
    return available;
  available.set(null, 0);
  const captured = new Set(
    projection.checkpoints.flatMap((checkpoint) =>
      checkpoint.runId !== null &&
      checkpoint.appRunOrdinal !== null &&
      checkpoint.status !== "stale"
        ? [checkpoint.runId]
        : [],
    ),
  );
  const attemptsById = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const providerTurnsById = new Map<
    OrchestrationV2ProviderTurn["id"],
    OrchestrationV2ProviderTurn
  >();
  const latestTurnByAttempt = new Map<RunAttemptId, OrchestrationV2ProviderTurn>();
  for (const turn of projection.providerTurns) {
    providerTurnsById.set(turn.id, turn);
    if (turn.runAttemptId === null) continue;
    const latest = latestTurnByAttempt.get(turn.runAttemptId);
    if (latest === undefined || turn.ordinal > latest.ordinal) {
      latestTurnByAttempt.set(turn.runAttemptId, turn);
    }
  }
  for (const run of projection.runs) {
    if (
      providerThread.firstRunOrdinal === run.ordinal + 1 &&
      findProviderHandoffAtRewindBoundary(providerThread, run, projection.contextHandoffs)?.delivery
        ?.status === "inline" &&
      findRevertCheckpoint(projection, run.ordinal)?.conversationOnly
    ) {
      available.set(run.id, run.ordinal);
    }
    if (run.activeAttemptId === null || !captured.has(run.id)) continue;
    const attempt = attemptsById.get(run.activeAttemptId);
    const providerTurn =
      latestTurnByAttempt.get(run.activeAttemptId) ??
      (attempt?.providerTurnId == null ? undefined : providerTurnsById.get(attempt.providerTurnId));
    // A ready file checkpoint alone cannot restore the provider conversation.
    if (providerTurn?.providerThreadId === providerThread.id) available.set(run.id, run.ordinal);
  }
  return available;
}
export function rewindTarget(projection: ThreadOutline, messageId: MessageId) {
  const runs = projection.runs.filter((run) => run.status !== "rolled_back");
  const index = runs.findIndex((run) => run.userMessageId === messageId);
  const run = runs[index];
  if (!run || runs.some((r) => r.completedAt === null)) return null;
  const previous = runs[index - 1];
  if (!previous && run.ordinal !== 1) return null;
  const turnCount = deriveAvailableRevertTurnCounts(projection).get(previous?.id ?? null);
  if (turnCount === undefined) return null;
  const checkpoint = findRevertCheckpoint(projection, turnCount);
  if (!checkpoint) return null;
  const changes = projection.checkpoints.filter(
    (c) => c.status !== "stale" && (c.appRunOrdinal ?? 0) > turnCount,
  );
  const files = [...new Set(changes.flatMap((c) => c.files.map((f) => f.path)))];
  return { turnCount, checkpoint, files, count: runs.length - index, last: runs.at(-1)?.id };
}
