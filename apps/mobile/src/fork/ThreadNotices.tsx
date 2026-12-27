import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type LateAnswer,
  lateAnswer,
  lateAnswerOptions,
  lateAnswerTurn,
} from "@t3tools/client-runtime/fork/lateAnswer";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ForkWait, ForkWaitReason } from "@t3tools/contracts/fork/waits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type WaitButton,
  waitButtons,
  waitText,
  WAITS_WITH_ACCOUNT_CHOICE,
  type WaitWords,
} from "@t3tools/shared/fork/waitText";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { type AppSymbolName, SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListSection } from "../components/ui/ListSection";
import { openSettings } from "../features/settings/settings-navigation";
import { uuidv4 } from "../lib/uuid";
import { serverEnvironment } from "../state/server";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { forkMachines } from "./machines";
import { openMoveThreads } from "./sheets";
import { useWriteToMachine } from "./state";
import { useWaitWords } from "./words";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

const ICONS: Readonly<Record<ForkWaitReason, AppSymbolName>> = {
  accountUsedUp: "chart.bar.xaxis",
  accountSignedOut: "key",
  backgroundCommand: "terminal",
  agentQuestion: "timer",
  planApproval: "timer",
  permissionRequest: "timer",
  guestMessage: "timer",
  temporaryError: "arrow.clockwise",
  move: "arrow.left.arrow.right",
};

function NoticeCard({
  icon,
  title,
  detail,
  onDismiss,
  children,
}: {
  readonly icon: AppSymbolName;
  readonly title: string;
  readonly detail: string;
  readonly onDismiss?: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-screen p-3">
      <View className="flex-row gap-2.5">
        <View className="pt-0.5">
          <SymbolView
            name={icon}
            size={16}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
          />
        </View>
        <View accessibilityLiveRegion="polite" className="min-w-0 flex-1 gap-0.5">
          <Text className="text-sm font-t3-bold text-foreground">{title}</Text>
          <Text className="text-sm text-foreground-secondary">{detail}</Text>
        </View>
        {onDismiss === undefined ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Leave it as it is"
            hitSlop={12}
            className="size-6 items-center justify-center active:opacity-60"
            onPress={onDismiss}
          >
            <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-muted" />
          </Pressable>
        )}
      </View>
      {children}
    </View>
  );
}

function LinkButton({
  label,
  disabled = false,
  onPress,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={{ left: 8, right: 8 }}
      className="min-h-11 justify-center active:opacity-70"
      onPress={onPress}
    >
      <Text
        className={
          disabled
            ? "text-sm font-t3-medium text-foreground-muted"
            : "text-sm font-t3-medium text-primary-text"
        }
      >
        {label}
      </Text>
    </Pressable>
  );
}

function WaitCard({
  thread,
  wait,
  words,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly wait: ForkWait;
  readonly words: WaitWords;
}) {
  const { environmentId } = thread;
  const navigation = useNavigation();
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
  const { title, detail } = waitText(wait, words);
  const buttons = waitButtons(wait, words);
  const main = buttons.find(({ isMain }) => isMain === true);
  return (
    <NoticeCard icon={ICONS[wait.reason]} title={title} detail={detail}>
      {main === undefined ? null : (
        <View className="pl-[26px]">
          <Button
            label={main.label}
            tone="primary"
            size="compact"
            disabled={isBusy}
            onPress={() => void press(main)}
          />
        </View>
      )}
      {/* The margins cancel the touch height of the links, so that they sit right under the text. */}
      <View className="-mb-3 -mt-2 flex-row flex-wrap gap-x-5 pl-[26px]">
        {buttons
          .filter((button) => button !== main)
          .map((button) => (
            <LinkButton
              key={button.label}
              label={button.label}
              disabled={isBusy}
              onPress={() => void press(button)}
            />
          ))}
        {WAITS_WITH_ACCOUNT_CHOICE.has(wait.reason) ? (
          <LinkButton
            label="Other account…"
            onPress={() => openMoveThreads({ type: "threads", threads: [thread] })}
          />
        ) : null}
        {wait.reason === "accountSignedOut" ? (
          <LinkButton
            label="Accounts"
            onPress={() => openSettings(navigation, "SettingsAccounts")}
          />
        ) : null}
      </View>
    </NoticeCard>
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
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const updateThreads = useAtomCommand(forkMachines.updateThreads, { reportFailure: false });
  const write = useWriteToMachine(environmentId);
  const [isBusy, setIsBusy] = useState(false);
  const send = async (option: string) => {
    setIsBusy(true);
    const messageId = MessageId.make(uuidv4());
    await write(() =>
      startTurn({ environmentId, input: lateAnswerTurn(thread, late, option, messageId) }),
    );
    setIsBusy(false);
  };
  const options = lateAnswerOptions(late);
  return (
    <NoticeCard
      icon="questionmark.bubble"
      title="The agent continued without your answer"
      detail="You can still answer here or below."
      onDismiss={() =>
        void updateThreads({
          environmentId,
          input: { threadIds: [thread.id], leftAnswer: late.requestId },
        })
      }
    >
      {late.questions.map(({ id, question }) => (
        <Text key={id} className="text-sm text-foreground">
          {question}
        </Text>
      ))}
      {options.length === 0 ? null : (
        <ListSection separated>
          {options.map((option) => (
            <ListActionRow
              key={option}
              label={option}
              disabled={isBusy}
              onPress={() => void send(option)}
            />
          ))}
        </ListSection>
      )}
    </NoticeCard>
  );
}

function Notices({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const waits = useAtomValue(forkMachines.threadWaitsAtom(ref));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(thread.environmentId)) ?? NO_PROVIDERS;
  const late = useAtomValue(environmentThreadDetails.structureValueAtom(ref, lateAnswer));
  const left = useAtomValue(forkMachines.threadRuleAtom(ref))?.leftAnswer;
  const words = useWaitWords(providers, thread.modelSelection.model);
  return (
    <>
      {waits.map((wait) => (
        <WaitCard key={wait.id} thread={thread} wait={wait} words={words} />
      ))}
      {late === null || late.requestId === left ? null : (
        <LateAnswerCard key={late.requestId} thread={thread} late={late} />
      )}
    </>
  );
}

/** What the open thread waits for, and how it continues by itself. T3 Code's own servers keep its notice. */
export function ThreadNotices({
  thread,
  children,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly children: ReactNode;
}) {
  const hasFork = useAtomValue(forkMachines.hasForkAtom(thread.environmentId));
  return hasFork ? <Notices thread={thread} /> : children;
}
