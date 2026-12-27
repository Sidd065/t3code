import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { answeringSignal } from "@t3tools/client-runtime/fork/answering";
import {
  type LateAnswer,
  lateAnswer,
  lateAnswerOptions,
  lateAnswerText,
} from "@t3tools/client-runtime/fork/lateAnswer";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import type { ForkWait, ForkWaitReason } from "@t3tools/contracts/fork/waits";
import {
  type WaitButton,
  waitButtons,
  waitText,
  type WaitWords,
} from "@t3tools/shared/fork/waitText";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import {
  ArrowRightLeftIcon,
  GaugeIcon,
  KeyRoundIcon,
  MessageCircleQuestionIcon,
  RefreshCwIcon,
  TerminalIcon,
  TimerIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { ComposerBanner } from "../components/chat/ComposerBanner";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { newMessageId } from "../lib/utils";
import { usePendingUserInputAnswers } from "../questionAttachments";
import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../state/server";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { openMoveThreadsDialog } from "./moveThreadsRequest";
import { forkMachines, useWriteToMachine } from "./state";
import { useWaitWords } from "./words";

const NO_FORK = Atom.make(false).pipe(Atom.withLabel("fork:no-thread:runs"));
const NO_WAITS = Atom.make<ReadonlyArray<ForkWait>>([]).pipe(
  Atom.withLabel("fork:no-thread:waits"),
);
const NO_PROVIDERS = Atom.make(EMPTY_SERVER_PROVIDERS).pipe(
  Atom.withLabel("fork:no-thread:providers"),
);
const NO_LATE_ANSWER = Atom.make<LateAnswer | null>(null).pipe(
  Atom.withLabel("fork:no-thread:late-answer"),
);

const ICONS: Readonly<Record<ForkWaitReason, ReactNode>> = {
  accountUsedUp: <GaugeIcon />,
  accountSignedOut: <KeyRoundIcon />,
  backgroundCommand: <TerminalIcon />,
  agentQuestion: <TimerIcon />,
  planApproval: <TimerIcon />,
  permissionRequest: <TimerIcon />,
  guestMessage: <TimerIcon />,
  temporaryError: <RefreshCwIcon />,
  move: <ArrowRightLeftIcon />,
};

/** Stops where another account can help, so the owner can also pick one. */
const CAN_MOVE: ReadonlySet<ForkWaitReason> = new Set([
  "accountUsedUp",
  "accountSignedOut",
  "backgroundCommand",
  "temporaryError",
]);

function WaitActions({
  thread,
  wait,
  words,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly wait: ForkWait;
  readonly words: WaitWords;
}) {
  const { environmentId } = thread;
  const act = useAtomCommand(forkMachines.act, { reportFailure: false });
  const move = useAtomCommand(forkMachines.moveThreads, { reportFailure: false });
  const write = useWriteToMachine(environmentId);
  const [isBusy, setIsBusy] = useState(false);
  const press = async ({ action }: WaitButton) => {
    setIsBusy(true);
    await write(() =>
      action.type === "takeBack"
        ? move({ environmentId, input: { threadIds: [thread.id], to: null } })
        : act({ environmentId, input: { waitId: wait.id, action } }),
    );
    setIsBusy(false);
  };
  return (
    <>
      {waitButtons(wait, words).map((button) => (
        <Button
          key={button.label}
          size="xs"
          variant={button.isMain === true ? "default" : "ghost"}
          disabled={isBusy}
          onClick={() => void press(button)}
        >
          {button.label}
        </Button>
      ))}
      {CAN_MOVE.has(wait.reason) ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => openMoveThreadsDialog({ type: "threads", threads: [thread] })}
        >
          Other account…
        </Button>
      ) : null}
      {wait.reason === "accountSignedOut" ? (
        <Button size="xs" variant="ghost" render={<Link to="/settings/accounts" />}>
          Accounts
        </Button>
      ) : null}
    </>
  );
}

/** A question gets its whole time again while the owner writes an answer. */
function useAnswering(thread: EnvironmentThreadShell | null, waits: ReadonlyArray<ForkWait>) {
  const act = useAtomCommand(forkMachines.act, { reportFailure: false });
  const environmentId = thread?.environmentId;
  const threadId = thread?.id;
  const waitId = waits.find(({ reason }) => reason === "agentQuestion")?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the answer lives in a store that this screen does not render, and each key goes to the server as a sign of life
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined || waitId === undefined) return;
    const requestId = waitId.slice(waitId.indexOf(":") + 1);
    const draft = userInputDraftKey(environmentId, threadId, requestId);
    const signal = answeringSignal(
      () => void act({ environmentId, input: { waitId, action: { type: "answering" } } }),
    );
    return usePendingUserInputAnswers.subscribe((answers, previous) => {
      if (answers[draft] !== previous[draft]) signal(Date.now());
    });
  }, [act, environmentId, threadId, waitId]);
}

function LateAnswerCard({
  thread,
  late,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly late: LateAnswer;
}) {
  const { environmentId } = thread;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const write = useWriteToMachine(environmentId);
  const [isBusy, setIsBusy] = useState(false);
  const options = lateAnswerOptions(late);
  const send = async (option: string) => {
    setIsBusy(true);
    await write(() =>
      startTurn({
        environmentId,
        input: {
          threadId: thread.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: lateAnswerText(late, option),
            attachments: [],
          },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        },
      }),
    );
    setIsBusy(false);
  };
  return (
    <ComposerBanner.Body>
      <div className="flex flex-col gap-1.5 pe-2 pb-1.5">
        {late.questions.map(({ id, question }) => (
          <p key={id} className="text-foreground">
            {question}
          </p>
        ))}
        {options.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {options.map((option) => (
              <Button
                key={option}
                size="xs"
                variant="outline"
                disabled={isBusy}
                onClick={() => void send(option)}
              >
                {option}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </ComposerBanner.Body>
  );
}

const DISMISSED_KEY = "fork:late-answers-dismissed";
const Dismissed = Schema.Array(Schema.String);
const NONE_DISMISSED: typeof Dismissed.Type = [];

/**
 * What the open thread waits for, and how it goes on by itself. Null on a server without the fork,
 * where T3 Code's own notice about limits stays.
 */
export function useThreadNotices(
  thread: EnvironmentThreadShell | null,
): ReadonlyArray<ComposerBannerStackItem> | null {
  const ref = thread === null ? null : scopeThreadRef(thread.environmentId, thread.id);
  const hasFork = useAtomValue(
    thread === null ? NO_FORK : forkMachines.hasForkAtom(thread.environmentId),
  );
  const waits = useAtomValue(ref === null ? NO_WAITS : forkMachines.threadWaitsAtom(ref));
  const providers = useAtomValue(
    thread === null ? NO_PROVIDERS : providersIgnoringCheckedAtAtom(thread.environmentId),
  );
  const late = useAtomValue(
    ref === null ? NO_LATE_ANSWER : environmentThreadDetails.structureValueAtom(ref, lateAnswer),
  );
  const [dismissed, setDismissed] = useLocalStorage(DISMISSED_KEY, NONE_DISMISSED, Dismissed);
  const words = useWaitWords(providers, thread?.modelSelection.model ?? null);
  useAnswering(thread, waits);
  if (thread === null || !hasFork) return null;
  const items = waits.map((wait): ComposerBannerStackItem => {
    const { title, detail } = waitText(wait, words);
    return {
      id: `fork-wait:${wait.id}`,
      variant: "warning",
      group: "environment",
      icon: ICONS[wait.reason],
      title,
      actions: <WaitActions thread={thread} wait={wait} words={words} />,
      children: (
        <ComposerBanner.Body>
          <p className="pe-2 pb-1 text-muted-foreground">{detail}</p>
        </ComposerBanner.Body>
      ),
    };
  });
  if (late === null || dismissed.includes(late.requestId)) return items;
  return [
    ...items,
    {
      id: `fork-late-answer:${late.requestId}`,
      variant: "info",
      icon: <MessageCircleQuestionIcon />,
      title: "The agent continued without your answer",
      description: "You can still answer here or below.",
      children: <LateAnswerCard thread={thread} late={late} />,
      dismissLabel: "Leave it as it is",
      onDismiss: () => setDismissed((ids) => [...ids.slice(-99), late.requestId]),
    },
  ];
}
