import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rewindTarget } from "@t3tools/client-runtime/fork/rewind";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { rewindFileRestore } from "@t3tools/client-runtime/state/thread-repositories";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import { Alert, Pressable } from "react-native";
import { AppText } from "../components/ui/AppText";
import { appAtomRegistry as registry } from "../state/atom-registry";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../state/threads";
import { filesystemEnvironment } from "../state/filesystem";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope, readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { insertIntoMessage } from "./insertIntoMessage";

const pending = new Set<string>();
export function Rewind({
  environmentId,
  threadId,
  messageId,
  text,
  attachments,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  messageId: MessageId;
  text: string;
  attachments: boolean;
}) {
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const revert = useAtomCommand(threadEnvironment.revertCheckpoint, { reportFailure: false });
  if (!operate) return null;
  const ref = scopeThreadRef(environmentId, threadId);
  const key = scopedThreadKey(ref);
  const current = () => {
    const shell = registry.get(environmentThreadShells.threadShellAtom(ref));
    const projection = registry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    if (
      !shell ||
      !projection ||
      threadRuntimeIsActive(shell.runtime) ||
      pending.has(key) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return null;
    const provider = registry
      .get(serverEnvironment.providersValueAtom(environmentId))
      ?.find((p) => p.instanceId === shell.modelSelection.instanceId);
    if (!provider || provider.supportsConversationRollback === false) return null;
    const target = rewindTarget(projection, messageId);
    return target && { ...target, projection, worktreePath: shell.worktreePath };
  };
  const preview = async () => {
    const target = current();
    if (!target)
      return Alert.alert(
        "Rewind unavailable",
        "Wait for work to finish and reconnect. This turn needs a checkpoint in the current provider session.",
      );
    const { checkpoint, worktreePath, projection, files } = target;
    const folder =
      checkpoint.status === "missing" && worktreePath
        ? await executeAtomQuery(
            registry,
            filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath } }),
            { reportFailure: false },
          )
        : null;
    const restore =
      worktreePath &&
      rewindFileRestore({
        projection,
        checkpoint,
        taskFolder: folder?._tag === "Success" ? folder.value.taskFolder : null,
      });
    const submit = async (restoreFiles: boolean) => {
      const live = current();
      if (
        !live ||
        live.checkpoint.id !== checkpoint.id ||
        live.checkpoint.scopeId !== checkpoint.scopeId ||
        live.checkpoint.status !== checkpoint.status ||
        live.turnCount !== target.turnCount ||
        live.projection.thread.activeProviderThreadId !==
          projection.thread.activeProviderThreadId ||
        live.last !== target.last ||
        live.worktreePath !== worktreePath
      )
        return Alert.alert("Thread changed", "Review the rewind again.");
      pending.add(key);
      const result = await revert({
        environmentId,
        input: {
          threadId,
          turnCount: target.turnCount,
          checkpointId: checkpoint.id,
          scopeId: checkpoint.scopeId,
          restoreFiles,
        },
      }).finally(() => pending.delete(key));
      if (result._tag !== "Success") {
        const reason = squashAtomCommandFailure(result);
        return Alert.alert(
          "Rewind failed",
          reason instanceof Error ? reason.message : "Reconnect and check the conversation.",
        );
      }
      insertIntoMessage(key, text);
    };
    Alert.alert(
      "Rewind before this message?",
      [
        "Remove " +
          target.count +
          " turn(s) starting here and put the prompt text in your draft." +
          (attachments ? " Attachments must be added again." : ""),
        restore
          ? "Restoring " +
            restore +
            " can also undo your own edits. Recent recorded changes:\n" +
            (files.slice(0, 8).join("\n") || "No paths recorded") +
            (files.length > 8 ? "\n…" : "")
          : "Files will stay unchanged.",
      ].join("\n\n"),
      [
        { text: "Cancel", style: "cancel" },
        { text: "Conversation only", onPress: () => void submit(false) },
        ...(restore
          ? [
              {
                text: "Also restore " + restore,
                style: "destructive" as const,
                onPress: () => void submit(true),
              },
            ]
          : []),
      ],
    );
  };
  return (
    <Pressable accessibilityRole="button" hitSlop={6} onPress={() => void preview()}>
      <AppText className="text-xs text-foreground-secondary">Rewind</AppText>
    </Pressable>
  );
}
