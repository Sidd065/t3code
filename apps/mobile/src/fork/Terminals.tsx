import { terminalTitle } from "@t3tools/client-runtime/fork/terminalTitle";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { failureText } from "@t3tools/client-runtime/fork/failureText";
import { folderPath } from "@t3tools/client-runtime/fork/fileLocation";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isProviderAvailable } from "@t3tools/contracts/server";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { useState, useEffect, useRef } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import * as Dialog from "../components/ui/Dialog";
import { ScreenScrollView } from "../components/ui/ScreenScrollView";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { useOpenThread } from "../features/threads/thread-inspector-navigation";
import { useThreadShell } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";
import { ThreadTerminal, useTerminalAccess } from "../features/terminal/ThreadTerminalRouteScreen";
import { useKnownTerminalSessions } from "../state/use-terminal-session";
import { forkMachines } from "./machines";

type Props = StaticScreenProps<{ environmentId?: string; cwd?: string }>;
export function Terminals({ route: { params } }: Props) {
  const machines = useAtomValue(forkMachines.machinesAtom);
  const [choice, choose] = useState(params.environmentId ?? machines[0]?.environmentId);
  if (choice === undefined && machines[0]) choose(machines[0].environmentId);
  const machine =
    choice === undefined ? machines[0] : machines.find((m) => m.environmentId === choice);
  return (
    <SettingsScreen title="Terminals" subtitle={machine?.label}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-4 pt-4 pb-16"
      >
        {machines.length > 1 || !machine ? (
          <View className="flex-row flex-wrap gap-2">
            {machines.map((m) => (
              <Button
                key={m.environmentId}
                label={m.label}
                disabled={m === machine}
                onPress={() => choose(m.environmentId)}
              />
            ))}
          </View>
        ) : null}
        {machine?.online ? (
          <Machine
            key={machine.environmentId}
            machine={machine}
            initial={machine.environmentId === params.environmentId ? params.cwd : undefined}
          />
        ) : (
          <Text>{machine ? "This machine is offline." : "Choose a connected machine."}</Text>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function Machine({ machine, initial }: { machine: ForkMachine; initial: string | undefined }) {
  const { environmentId } = machine;
  const read = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const operate = useAtomValue(forkMachines.createTerminal.permissionAtom(environmentId));
  const supports = useAtomValue(forkMachines.levelAtom(environmentId)) >= 7;
  const [creating, show] = useState(initial !== undefined);
  const list = useEnvironmentQuery(
    read ? terminalEnvironment.metadata({ environmentId, input: null }) : null,
  );
  if (!read) return <Text>Terminal access is unavailable.</Text>;
  return (
    <>
      {operate && supports ? (
        creating ? (
          <Launch
            machine={machine}
            initial={initial ?? machine.config?.homeDirectory ?? "~"}
            close={() => show(false)}
          />
        ) : (
          <Button label="New terminal" tone="primary" onPress={() => show(true)} />
        )
      ) : !supports ? (
        <Text>Update this machine to create and rename terminals.</Text>
      ) : null}
      {list.error ? (
        <Text accessibilityRole="alert">{list.error}</Text>
      ) : !list.data ? (
        <Text>Loading terminals…</Text>
      ) : !list.data.length ? (
        <Text>No terminals on this machine.</Text>
      ) : (
        list.data.map((session) => (
          <Session
            key={JSON.stringify([session.threadId, session.terminalId])}
            environmentId={environmentId}
            session={session}
            operate={operate}
            rename={supports}
          />
        ))
      )}
    </>
  );
}

function Session({
  environmentId,
  session,
  operate,
  rename,
}: {
  environmentId: EnvironmentId;
  session: TerminalSummary;
  operate: boolean;
  rename: boolean;
}) {
  const navigation = useNavigation();
  const open = useOpenThread();
  const { threadId, terminalId, cwd, status } = session;
  const label = terminalTitle(session);
  const target = { threadId, terminalId };
  const thread = useThreadShell(
    threadId.startsWith("fork-terminal-")
      ? null
      : { environmentId, threadId: ThreadId.make(threadId) },
  );
  const update = useAtomCommand(forkMachines.renameTerminal);
  const close = useAtomCommand(terminalEnvironment.close);
  const edit = () =>
    Dialog.prompt({
      title: "Rename terminal",
      label: "Name",
      initialValue: label,
      confirmText: "Rename",
      onCancel: () => {},
      onConfirm: async (name) => {
        if (!name.trim() || name.trim().length > 80)
          return Dialog.alert("Invalid name", "Enter 1 to 80 characters.");
        const result = await update({ environmentId, input: { ...target, name: name.trim() } });
        if (result._tag === "Failure") Dialog.alert("Rename failed", failureText(result));
      },
    });
  const remove = () =>
    Dialog.confirm({
      title: "Close " + label + "?",
      message: "This stops the process and clears terminal history.",
      destructive: true,
      confirmText: "Close terminal",
      onConfirm: async () => {
        const result = await close({ environmentId, input: { ...target, deleteHistory: true } });
        if (result._tag === "Failure") Dialog.alert("Close failed", failureText(result));
      },
    });
  return (
    <View className="gap-2 rounded-2xl bg-subtle p-3">
      <Text className="font-t3-bold text-base">{label}</Text>
      <Text className="text-sm text-foreground-secondary" selectable>
        {status} · {cwd}
      </Text>
      {thread ? (
        <Button
          label={"Chat · " + thread.title}
          tone="text"
          onPress={() => open({ environmentId, threadId })}
        />
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={status === "running" || status === "starting" ? "Open" : "View output"}
          onPress={() => navigation.navigate("ManagedTerminal", { environmentId, ...target, cwd })}
        />
        {operate && rename ? <Button label="Rename" tone="text" onPress={edit} /> : null}
        {operate ? <Button label="Close" tone="text" onPress={remove} /> : null}
      </View>
    </View>
  );
}

function Launch({
  machine,
  initial,
  close,
}: {
  machine: ForkMachine;
  initial: string;
  close: () => void;
}) {
  const { environmentId } = machine;
  const navigation = useNavigation();
  const create = useAtomCommand(forkMachines.createTerminal, { reportFailure: false });
  const [folder, setFolder] = useState(initial);
  const [name, setName] = useState("");
  const [shell, setShell] = useState("");
  const [command, setCommand] = useState("");
  const [mode, select] = useState("shell");
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a launch can finish after the user has switched machines
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const providers = machine.providers.filter(
    (p) =>
      (p.driver === "claudeAgent" || p.driver === "codex") &&
      p.enabled &&
      p.installed &&
      isProviderAvailable(p),
  );
  const provider = providers.find((p) => mode === "provider:" + p.instanceId);
  const launch = provider
    ? provider.driver === "codex"
      ? "codex"
      : "claude"
    : mode === "custom"
      ? command.trim()
      : "";
  const cwd = folderPath(folder, machine.config?.homeDirectory);
  const submit = async () => {
    if (!cwd || busy || (!launch && mode !== "shell")) return;
    setBusy(true);
    const result = await create({
      environmentId,
      input: {
        cwd,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(shell.trim() ? { shell: shell.trim() } : {}),
        ...(launch ? { command: launch } : {}),
        ...(provider ? { providerInstanceId: provider.instanceId } : {}),
      },
    });
    if (!active.current) return;
    setBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert("Terminal could not start", failureText(result));
      return;
    }
    if (!navigation.isFocused()) return;
    close();
    navigation.navigate("ManagedTerminal", { environmentId, ...result.value, cwd });
  };
  const input = (label: string, value: string, set: (text: string) => void, maxLength: number) => (
    <AppTextInput
      accessibilityLabel={label}
      placeholder={label}
      value={value}
      editable={!busy}
      onChangeText={set}
      autoCapitalize="none"
      autoCorrect={false}
      maxLength={maxLength}
    />
  );
  const option = (id: string, title: string) => (
    <Button
      key={id}
      label={title}
      tone={mode === id ? "primary" : "secondary"}
      disabled={busy}
      onPress={() => select(id)}
    />
  );
  return (
    <View className="gap-3">
      <Text className="font-t3-bold text-base">New terminal · {machine.label}</Text>
      {input("Working folder", folder, setFolder, 4096)}
      {!cwd ? <Text>Use an absolute path or ~/folder.</Text> : null}
      {input("Name (optional)", name, setName, 80)}
      {input("Shell executable (default if empty)", shell, setShell, 1024)}
      <View className="flex-row flex-wrap gap-2">
        {option("shell", "Shell only")}
        {option("custom", "Custom command")}
        {providers.map((p) =>
          option(
            "provider:" + p.instanceId,
            (p.driver === "codex" ? "Codex" : "Claude") + " · " + (p.displayName ?? p.instanceId),
          ),
        )}
      </View>
      {mode === "custom" ? input("Command to run", command, setCommand, 8192) : null}
      {mode !== "shell" ? (
        <Text className="text-sm text-foreground-secondary">
          The terminal exits when the command finishes. Keep secrets out of commands.
        </Text>
      ) : null}
      <View className="flex-row gap-2 flex-wrap">
        <Button
          label={mode === "shell" ? "Create shell" : provider ? "Run " + launch : "Run command"}
          tone="primary"
          disabled={busy || !cwd || (!launch && mode !== "shell")}
          onPress={() => void submit()}
        />
        <Button label="Cancel" tone="text" disabled={busy} onPress={close} />
      </View>
    </View>
  );
}

export function ManagedTerminal({
  route: { params },
}: StaticScreenProps<{
  environmentId: string;
  threadId: string;
  terminalId: string;
  cwd: string;
}>) {
  const environmentId = EnvironmentId.make(params.environmentId);
  const id = ThreadId.make(params.threadId);
  const access = useTerminalAccess(environmentId);
  const knownSessions = useKnownTerminalSessions({ environmentId, threadId: id });
  return (
    <ThreadTerminal
      key={JSON.stringify([environmentId, id, params.terminalId])}
      params={params}
      routeEnvironmentId={environmentId}
      managedCwd={params.cwd}
      thread={{ id, environmentId, worktreePath: null }}
      terminalId={params.terminalId}
      hasExplicitTerminalId
      access={access}
      knownSessions={knownSessions}
    />
  );
}
