import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type LateAnswer,
  lateAnswer,
  lateAnswerOptions,
  lateAnswerTurn,
} from "@t3tools/client-runtime/fork/lateAnswer";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ForkWait, ForkWaitReason } from "@t3tools/contracts/fork/waits";
import {
  type WaitButton,
  waitButtons,
  waitText,
  WAITS_WITH_ACCOUNT_CHOICE,
  type WaitWords,
} from "@t3tools/shared/fork/waitText";
import { Link } from "@tanstack/react-router";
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
import { type ReactNode, useState } from "react";

import { ComposerBanner } from "../components/chat/ComposerBanner";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { newMessageId } from "../lib/utils";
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
    <div className="flex flex-wrap gap-1.5 empty:hidden">
      {waitButtons(wait, words).map((button) => (
        <Button
          key={button.label}
          size="xs"
          variant={button.isMain === true ? "default" : "outline"}
          disabled={isBusy}
          onClick={() => void press(button)}
        >
          {button.label}
        </Button>
      ))}
      {WAITS_WITH_ACCOUNT_CHOICE.has(wait.reason) ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => openMoveThreadsDialog({ type: "threads", threads: [thread] })}
        >
          Other account…
        </Button>
      ) : null}
      {wait.reason === "accountSignedOut" ? (
        <Button size="xs" variant="outline" render={<Link to="/settings/accounts" />}>
          Accounts
        </Button>
      ) : null}
    </div>
  );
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
      startTurn({ environmentId, input: lateAnswerTurn(thread, late, option, newMessageId()) }),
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
  const left = useAtomValue(forkMachines.threadRuleAtom(ref))?.leftAnswer;
  const updateThreads = useAtomCommand(forkMachines.updateThreads, { reportFailure: false });
  const words = useWaitWords(providers, thread?.modelSelection.model ?? null);
  if (thread === null || !hasFork) return null;
  const items = waits.map((wait): ComposerBannerStackItem => {
    const { title, detail } = waitText(wait, words);
    return {
      id: `fork-wait:${wait.id}`,
      variant: "warning",
      group: "environment",
      icon: ICONS[wait.reason],
      title,
      children: (
        <ComposerBanner.Body>
          <div className="flex flex-col gap-1.5 pe-2 pb-1.5">
            <p className="text-muted-foreground">{detail}</p>
            <WaitActions thread={thread} wait={wait} words={words} />
          </div>
        </ComposerBanner.Body>
      ),
    };
  });
  if (late === null || late.requestId === left) return items;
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
      onDismiss: () =>
        void updateThreads({
          environmentId: thread.environmentId,
          input: { threadIds: [thread.id], leftAnswer: late.requestId },
        }),
    },
  ];
}
