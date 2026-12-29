/**
 * The messages of this app that wait for their machine: when one may wait, how it is kept, and
 * what is said about it. `client-runtime` has the rules, `sendHeldMessage.ts` does the sending.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createHeldMessages, type HeldMessageApp } from "@t3tools/client-runtime/fork/heldMessages";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { parseCodexFeedbackCommand } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

import { draftSendState } from "../components/chat/chatViewSend";
import { armFreshSession } from "../components/chat/freshSessionArms";
import { showComposerSendHeld } from "../components/chat/preparingComposerImages";
import type { useComposerSend } from "../components/chat/useComposerSend";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  checkoutPullRequestUrlToLink,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  composerTargetKey,
  DraftId,
  type DraftSessionState,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
} from "../composerDraftStore";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { readLocalStorageValue, setLocalStorageItem } from "../hooks/useLocalStorage";
import { draftModelSelectionApplies, threadHasStarted } from "../lib/chatThreadActions";
import { discardComposerDraftContent } from "../lib/discardComposerDraft";
import { draftSendGroup } from "../lib/draftThreadGroup";
import { newMessageId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { environmentSession, readEnvironmentScopeDenied } from "../state/session";
import { environmentShell } from "../state/shell";
import { DEFAULT_INTERACTION_MODE } from "../types";
import { showWaiting } from "./heldFields";
import { forkMachines } from "./state";
import { forkTexts } from "./texts";

const NewThread = Schema.Struct({
  createThread: Schema.Struct({
    projectId: ProjectId,
    title: Schema.String,
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    branch: Schema.NullOr(Schema.String),
    worktreePath: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
    group: Schema.optionalKey(ThreadGroup),
  }),
  prepareWorktree: Schema.optionalKey(
    Schema.Struct({
      projectCwd: Schema.String,
      baseBranch: Schema.optionalKey(Schema.String),
      plainProjectBaseBranch: Schema.optionalKey(Schema.String),
      startFromOrigin: Schema.optionalKey(Schema.Boolean),
      repositories: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String }))),
    }),
  ),
  runSetupScript: Schema.optionalKey(Schema.Boolean),
});

const HeldTurn = Schema.Struct({
  field: Schema.String,
  environmentId: EnvironmentId,
  commandId: CommandId,
  at: Schema.Number,
  isAfterOwn: Schema.optionalKey(Schema.Boolean),
  /** When the thread got its newest message, as far as the app knew. */
  newestAt: Schema.NullOr(Schema.String),
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.String,
  title: Schema.String,
  dispatchMode: Schema.Literals(["auto", "queue", "steer", "restart"]),
  startsFresh: Schema.Boolean,
  /** Left out, the thread's own model at that time is used. */
  modelSelection: Schema.optionalKey(ModelSelection),
  /** Left out, the thread keeps its own. */
  runtimeMode: Schema.optionalKey(RuntimeMode),
  bootstrap: Schema.optionalKey(NewThread),
  /** Digests of what the person sent. Any difference makes it another message. */
  content: Schema.String,
  model: Schema.NullOr(Schema.String),
  workspace: Schema.NullOr(Schema.String),
  baseBranch: Schema.NullOr(Schema.String),
});
export type HeldTurn = typeof HeldTurn.Type;

const STORAGE_KEY = "agent-companion:held-messages:v1";
const HeldTurns = Schema.Array(HeldTurn);
const NONE: ReadonlyArray<HeldTurn> = [];

const storage: HeldMessageApp<HeldTurn>["storage"] = {
  all: () => readLocalStorageValue(STORAGE_KEY, NONE, HeldTurns),
  save: (held) => write([...storage.all().filter(({ field }) => field !== held.field), held]),
  // Another window can hold a later message of the same field.
  remove: (held) => void write(storage.all().filter((one) => one.commandId !== held.commandId)),
};

function write(all: ReadonlyArray<HeldTurn>): boolean {
  try {
    setLocalStorageItem(STORAGE_KEY, all, HeldTurns);
  } catch {
    return false;
  }
  void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
  return true;
}

export const threadOf = ({ environmentId, threadId }: HeldTurn) =>
  scopeThreadRef(environmentId, threadId);

/** Where its text is now. A new thread takes over the field of its draft. */
export const placeOf = (held: HeldTurn): ComposerThreadTarget =>
  (held.bootstrap && resolveLiveComposerDraftTarget(DraftId.make(held.field))) ?? threadOf(held);

const contents = new WeakMap<ComposerThreadDraftState, string>();
function contentOf(draft: ComposerThreadDraftState): string {
  const known = contents.get(draft);
  if (known !== undefined) return known;
  const content = canonicalJsonDigest([
    draft.prompt,
    draft.images.map(({ id, sizeBytes }) => [id, sizeBytes]),
    draft.files.map(({ id }) => id),
    draft.terminalContexts,
    draft.previewAnnotations,
    draft.reviewComments,
    draft.threadContexts.map(({ contextId }) => contextId),
    draft.environmentContexts.map(({ contextId }) => contextId),
    draft.replyTo?.contextId ?? null,
  ]);
  contents.set(draft, content);
  return content;
}

const modelOf = ({
  activeProvider,
  modelSelectionByProvider,
  modelSelectionExplicit,
}: ComposerThreadDraftState) =>
  modelSelectionExplicit && activeProvider !== null
    ? canonicalJsonDigest(modelSelectionByProvider[activeProvider])
    : null;

const isNewWorktree = ({ envMode, worktreePath }: DraftSessionState) =>
  envMode === "worktree" && worktreePath === null;

const workspaceOf = (session: DraftSessionState) =>
  canonicalJsonDigest([
    session.environmentId,
    session.projectId,
    session.envMode,
    session.worktreePath,
    session.group?.id,
    ...(isNewWorktree(session) ? [session.startFromOrigin, session.worktreeRepositories] : []),
  ]);

function isUnchanged(held: HeldTurn): boolean {
  const { getComposerDraft, getDraftSession } = useComposerDraftStore.getState();
  const place = placeOf(held);
  const draft = getComposerDraft(place);
  if (draft === null || contentOf(draft) !== held.content) return false;
  // T3 Code drops the choice of a model from the field once the thread has taken it over.
  const model = modelOf(draft);
  if (model !== null && model !== held.model) return false;
  const session = typeof place === "string" ? getDraftSession(place) : null;
  return (
    session === null ||
    (workspaceOf(session) === held.workspace &&
      // T3 Code fills in a base that was still open.
      (held.baseBranch === null || session.branch === held.baseBranch))
  );
}

/** Guests count as well. A queued message that was edited counts as new. */
function isOvertaken(held: HeldTurn): boolean {
  const newestAt = readThreadShell(threadOf(held))?.latestUserAuthoredMessageAt;
  return newestAt != null && newestAt !== held.newestAt && Date.parse(newestAt) > held.at;
}

const heldAtom = Atom.make(NONE).pipe(Atom.keepAlive, Atom.withLabel("fork:held-messages"));
const readyMachinesAtom = Atom.make((get) => {
  const isReady = (environmentId: EnvironmentId) =>
    get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected" &&
    // Another device can have sent the text meanwhile, or another one.
    (get(forkTexts.heardAtom(environmentId)) || !get(forkMachines.hasForkAtom(environmentId))) &&
    get(environmentShell.statusAtom(environmentId)) === "live" &&
    get(environmentSession.sessionStateAtom(environmentId))._tag !== "Initial";
  return new Set(
    get(heldAtom).flatMap(({ environmentId }) => (isReady(environmentId) ? [environmentId] : [])),
  );
}).pipe(Atom.withLabel("fork:machines-ready-for-held-messages"));

const shown = new Map<string, () => void>();
/** T3 Code's composer, sidebar and Esc treat them like a message that waits for its pictures. */
function showHeld() {
  const fields = new Map(
    appAtomRegistry.get(heldAtom).map((held) => [composerTargetKey(placeOf(held)), held.field]),
  );
  for (const [key, end] of shown) {
    if (fields.has(key)) continue;
    shown.delete(key);
    end();
  }
  for (const [key, field] of fields) {
    if (shown.has(key)) continue;
    const ends = [showComposerSendHeld(key, () => messages.release(field)), showWaiting(key)];
    shown.set(key, () => ends.forEach((end) => end()));
  }
}

interface HeldMessageHost {
  readonly send: HeldMessageApp<HeldTurn>["send"];
  readonly open: (place: ComposerThreadTarget) => void;
}
let host: HeldMessageHost | null = null;

const IS_AWAY =
  "Its thread was archived or deleted meanwhile. Restore it in the settings, and the text is still there.";

function onNotSent(held: HeldTurn, reason: string) {
  const place = placeOf(held);
  const thread = readThreadShell(threadOf(held));
  const isListKnown = appAtomRegistry.get(environmentShell.hasSnapshotAtom(held.environmentId));
  const isInReach = thread !== null || typeof place === "string" || !isListKnown;
  const notice = toastManager.add(
    stackedThreadToast({
      type: "error",
      title: thread ? `Not sent to “${thread.title}”` : `Not sent: “${held.title}”`,
      description: isInReach ? reason : IS_AWAY,
      timeout: 0,
      actionProps: isInReach
        ? {
            children: "Open",
            onClick: () => {
              toastManager.close(notice);
              host?.open(place);
            },
          }
        : {
            children: "Copy message",
            onClick: () => void writeTextToClipboard(held.text).catch(() => undefined),
          },
      data: { hideCopyButton: true },
    }),
  );
}

const messages = createHeldMessages<HeldTurn>({
  storage,
  isUnchanged,
  isReady: ({ environmentId }) => appAtomRegistry.get(readyMachinesAtom).has(environmentId),
  isOvertaken,
  send: async (...args) => host?.send(...args) ?? "busy",
  clear: (held) => discardComposerDraftContent(placeOf(held)),
  onNotSent,
  onChange: (all) => {
    forkTexts.setHeld(all.map(threadOf));
    appAtomRegistry.set(heldAtom, all);
    showHeld();
  },
});

export function startHeldMessages(app: HeldMessageHost) {
  host = app;
  for (const held of storage.all()) {
    if (held.startsFresh) armFreshSession(scopedThreadKey(threadOf(held)));
  }
  const stops = [
    appAtomRegistry.subscribe(readyMachinesAtom, messages.look),
    useComposerDraftStore.subscribe(() => {
      messages.look();
      showHeld();
    }),
    messages.start(),
  ];
  return () => stops.forEach((stop) => stop());
}

type SendInput = Parameters<typeof useComposerSend>[0];
type SendContext = ReturnType<NonNullable<SendInput["composerRef"]["current"]>["getSendContext"]>;

/** Before the message, a pull request's checkout or a move to a worktree needs the machine. */
export function canThreadWait({
  activeMessageCount,
  activeThread,
  draftThread,
  isServerThread,
  sendEnvMode,
}: Pick<
  SendInput,
  "activeMessageCount" | "activeThread" | "draftThread" | "isServerThread" | "sendEnvMode"
>): boolean {
  const movesToWorktree =
    isServerThread &&
    activeMessageCount === 0 &&
    sendEnvMode === "worktree" &&
    !activeThread?.worktreePath;
  return !movesToWorktree && checkoutPullRequestUrlToLink(draftThread) === null;
}

/** Whether the message would go out the same way later, when nobody looks at it. */
export function canWaitForMachine(
  input: SendInput,
  prompt: string,
  context: SendContext | undefined,
): boolean {
  if (context === undefined || input.queuedRunEdit.isEditing) return false;
  return (
    canThreadWait(input) &&
    context.multipleModelSelections === null &&
    context.shownPendingApprovalIds.length === 0 &&
    !(context.selectedProvider === "codex" && parseCodexFeedbackCommand(prompt.trim()) !== null) &&
    !readEnvironmentScopeDenied(input.environmentId, AuthOrchestrationOperateScope)
  );
}

/** What T3 Code has worked out by the time a message would leave. */
interface PlannedMessage {
  readonly thread: NonNullable<SendInput["activeThread"]>;
  readonly project: NonNullable<SendInput["activeProject"]>;
  readonly text: string;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly dispatchMode: ComposerDispatchMode;
  readonly startsFresh: boolean;
  /** Null without a new worktree, undefined where the machine picks its base. */
  readonly baseBranch: string | null | undefined;
  readonly plainProjectBaseBranch: string | undefined;
}

export function holdMessage(input: SendInput, planned: PlannedMessage): void {
  const { composerDraftTarget, draftThread, environmentId, runtimeMode } = input;
  const { baseBranch, modelSelection, plainProjectBaseBranch, project, thread, title } = planned;
  const { getComposerDraft, setDraftThreadContext } = useComposerDraftStore.getState();
  const draft = getComposerDraft(composerDraftTarget);
  if (draft === null) return;
  const isNew = input.isLocalDraftThread;
  // Otherwise T3 Code could still replace it with the default of the project.
  if (isNew) setDraftThreadContext(composerDraftTarget, { workspaceExplicit: true });
  const group = isNew ? draftSendGroup(draftThread?.group, environmentId) : undefined;
  const ref = scopeThreadRef(environmentId, thread.id);
  messages.hold({
    field: composerTargetKey(composerDraftTarget),
    environmentId,
    commandId: CommandId.make(randomUUID()),
    at: Date.now(),
    ...(draftSendState(scopedThreadKey(ref)).sendInFlight.current ? { isAfterOwn: true } : {}),
    newestAt: readThreadShell(ref)?.latestUserAuthoredMessageAt ?? null,
    threadId: thread.id,
    messageId: newMessageId(),
    text: planned.text,
    title,
    dispatchMode: planned.dispatchMode,
    startsFresh: planned.startsFresh,
    ...(draftModelSelectionApplies(draft, !isNew && threadHasStarted(thread))
      ? { modelSelection }
      : {}),
    ...(isNew || runtimeMode !== thread.runtimeMode ? { runtimeMode } : {}),
    ...(isNew
      ? {
          bootstrap: {
            createThread: {
              projectId: project.id,
              title,
              modelSelection,
              runtimeMode,
              interactionMode: DEFAULT_INTERACTION_MODE,
              // The machine knows best which branch its folder is on by then.
              branch: input.sendEnvMode === "worktree" ? input.activeThreadBranch : null,
              worktreePath: thread.worktreePath,
              createdAt: thread.createdAt,
              ...(group ? { group } : {}),
            },
            ...(baseBranch === null
              ? {}
              : {
                  prepareWorktree: {
                    projectCwd: project.workspaceRoot,
                    ...(baseBranch === undefined ? {} : { baseBranch }),
                    ...(baseBranch === undefined && plainProjectBaseBranch
                      ? { plainProjectBaseBranch }
                      : {}),
                    ...(input.startFromOrigin ? { startFromOrigin: true } : {}),
                    ...(input.worktreeRepositories
                      ? { repositories: input.worktreeRepositories }
                      : {}),
                  },
                  runSetupScript: true,
                }),
          },
        }
      : {}),
    content: contentOf(draft),
    model: modelOf(draft),
    workspace: isNew && draftThread ? workspaceOf(draftThread) : null,
    baseBranch: isNew && draftThread && isNewWorktree(draftThread) ? draftThread.branch : null,
  });
}
