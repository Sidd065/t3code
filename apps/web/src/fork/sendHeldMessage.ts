import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { wasBootstrapThreadDeleted, wasLaunchThreadIdTaken } from "@t3tools/client-runtime/errors";
import { failureText } from "@t3tools/client-runtime/fork/failureText";
import { type HeldMessageResult, notSent } from "@t3tools/client-runtime/fork/heldMessages";
import {
  runAtomCommand,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { getMessages } from "gt-react";

import { resolveDefaultWorktreeBaseBranch } from "../components/BranchToolbar.logic";
import { boundAttachmentIds, withMessageContext } from "../components/ChatView.logic";
import { draftSendState, prepareTurnAttachments } from "../components/chat/chatViewSend";
import { disarmFreshSession, readFreshSessionArm } from "../components/chat/freshSessionArms";
import { liveAttachmentCapabilities } from "../components/chat/useComposerSend";
import {
  composerFileNeedsReattach,
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  useComposerDraftStore,
} from "../composerDraftStore";
import {
  readAttachmentUpload,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../lib/attachmentUploadQueue";
import { buildMessageContext } from "../lib/composerContextRecords";
import { filterTerminalContextsWithText } from "../lib/terminalContext";
import { newThreadId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readThreadShell } from "../state/entities";
import { readInitialBranchRefs } from "../state/queries";
import { readEnvironmentScopeDenied } from "../state/session";
import { startComposerTurn, threadEnvironment } from "../state/threads";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE } from "../types";
import { ensureWorktreeLayoutApproved } from "../worktreeLayoutApproval";
import { type HeldTurn, placeOf, threadOf } from "./heldMessages";

const run: typeof runAtomCommand = (registry, command, input) =>
  runAtomCommand(registry, command, input, { reportFailure: false });

/** T3 Code takes a second question for a "no" to the first, so one waits for the other. */
let lastQuestion: Promise<unknown> = Promise.resolve();
function inTurn<A>(ask: () => Promise<A>): Promise<A> {
  const answer = lastQuestion.then(ask);
  lastQuestion = answer.catch(() => undefined);
  return answer;
}

/** The base of a new worktree could not be looked up while the machine was away. */
async function withBaseBranch({ bootstrap, environmentId }: HeldTurn) {
  const worktree = bootstrap?.prepareWorktree;
  if (!worktree || worktree.baseBranch !== undefined) return bootstrap;
  const refs = await readInitialBranchRefs(environmentId, worktree.projectCwd);
  const baseBranch = resolveDefaultWorktreeBaseBranch(refs);
  if (baseBranch === null) return bootstrap;
  return {
    ...bootstrap,
    createThread: { ...bootstrap.createThread, branch: baseBranch },
    prepareWorktree: { ...worktree, baseBranch },
  };
}

/** Does for a held message what T3 Code's composer does for one that leaves at once. */
export async function sendHeldMessage(
  held: HeldTurn,
  isWanted: () => boolean,
  onLeave: () => void,
): Promise<HeldMessageResult> {
  const { environmentId, runtimeMode, threadId } = held;
  const thread = threadOf(held);
  const threadKey = scopedThreadKey(thread);
  const { sendInFlight } = draftSendState(threadKey);
  if (sendInFlight.current) return "busy";
  if (readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope)) {
    return { reason: "This app may only read on that machine.", isFinal: true };
  }
  const bootstrap = await withBaseBranch(held);
  const draftTarget = placeOf(held);
  const draft = useComposerDraftStore.getState().getComposerDraft(draftTarget);
  if (draft === null) return "busy";

  if (bootstrap?.prepareWorktree) {
    const { projectId } = bootstrap.createThread;
    const projectTitle =
      readProject(scopeProjectRef(environmentId, projectId))?.title ?? held.title;
    const layout = await inTurn(async () =>
      isWanted()
        ? ensureWorktreeLayoutApproved({ environmentId, projectId, projectTitle })
        : undefined,
    );
    if (layout === undefined) return "busy";
    if (layout.status === "blocked") return { reason: layout.message, isFinal: true };
    if (layout.status === "cancelled") {
      return { reason: "The project may not run its worktree commands.", isFinal: true };
    }
  }

  const { fileBlockReason, supportsAttachmentUploads } = liveAttachmentCapabilities(
    environmentId,
    draft.files,
    await getMessages(),
  );
  if (fileBlockReason !== null) return { reason: fileBlockReason, isFinal: false };
  const attachments = [...draft.images, ...draft.files];
  if (supportsAttachmentUploads) {
    for (const image of attachments) {
      const isFailed = readAttachmentUpload(image.id)?.status === "failed";
      const upload = isFailed ? retryAttachmentUpload : startAttachmentUpload;
      upload({ environmentId, image, draftTarget });
    }
  }
  const prepared = await settlePromise(() =>
    prepareTurnAttachments({
      environmentId,
      attachments,
      usesAttachmentUploads: supportsAttachmentUploads,
      draftTarget,
    }),
  );
  if (prepared._tag === "Failure") {
    // Only pictures outlive a restart of the app without having been uploaded.
    const { getComposerDraft } = useComposerDraftStore.getState();
    const lost = getComposerDraft(draftTarget)?.files.find(composerFileNeedsReattach);
    return lost
      ? { reason: `Attach “${lost.name}” again. The app no longer has the file.`, isFinal: true }
      : { reason: failureText(prepared), isFinal: false };
  }
  if (sendInFlight.current || !isWanted()) return "busy";
  onLeave();
  sendInFlight.current = true;
  try {
    const attachmentIds = boundAttachmentIds(prepared.value, attachments);
    const ownRuntimeMode = readThreadShell(thread)?.runtimeMode;
    if (!bootstrap && runtimeMode && runtimeMode !== ownRuntimeMode) {
      const changed = await run(appAtomRegistry, threadEnvironment.setRuntimeMode, {
        environmentId,
        input: { threadId, runtimeMode },
      });
      if (changed._tag === "Failure") return notSent(changed);
    }

    const freshArm = held.startsFresh ? readFreshSessionArm(threadKey) : undefined;
    if (bootstrap) markPromotedDraftThreadByRef(thread);
    const started = await run(appAtomRegistry, startComposerTurn, {
      environmentId,
      input: {
        commandId: held.commandId,
        threadId,
        message: {
          messageId: held.messageId,
          role: "user",
          attachments: prepared.value,
          ...withMessageContext({
            text: held.text,
            context: buildMessageContext({
              ...draft,
              terminalContexts: filterTerminalContextsWithText(draft.terminalContexts),
              attachments: attachments.map((attachment, index) => ({
                attachment,
                attachmentId: attachmentIds[index]!,
              })),
            }),
          }),
        },
        ...(held.modelSelection ? { modelSelection: held.modelSelection } : {}),
        titleSeed: held.title,
        runtimeMode: runtimeMode ?? ownRuntimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: held.dispatchMode,
        ...(freshArm === undefined ? {} : { freshContext: true }),
        ...(bootstrap ? { bootstrap } : {}),
        // A break is waited for here, where a restart of the app does not lose the message.
        resendAfterSocketLoss: false,
      },
    });
    if (started._tag === "Success") {
      if (freshArm !== undefined) disarmFreshSession(threadKey, freshArm);
      return "sent";
    }

    const session =
      typeof draftTarget === "string"
        ? useComposerDraftStore.getState().getDraftSession(draftTarget)
        : null;
    if (typeof draftTarget === "string" && session !== null) {
      const error = squashAtomCommandFailure(started);
      const isIdUsedUp = wasBootstrapThreadDeleted(error) || wasLaunchThreadIdTaken(error);
      restoreFailedDraftThread(draftTarget, session, isIdUsedUp ? newThreadId() : threadId);
    }
    return notSent(started);
  } finally {
    sendInFlight.current = false;
  }
}
