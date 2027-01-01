import { terminalTitle } from "@t3tools/client-runtime/fork/terminalTitle";
import { useAtomValue } from "@effect/atom-react";
import { accountGroups } from "@t3tools/client-runtime/fork/accounts";
import { TerminalForm } from "./TerminalForm";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { PlusIcon, SquareTerminalIcon } from "lucide-react";
import { useState } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../appearanceFonts";
import { DialogWindow } from "../components/DialogWindow";
import { TerminalViewport } from "../components/ThreadTerminalDrawer";
import { Button } from "../components/ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useThreadShell } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { useKnownTerminalSessions } from "../state/terminalSessions";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { forkMachines, useForkMachines } from "./state";
import {
  hideTerminals,
  terminalsLabel,
  useTerminalRequest,
  useTerminalCreation,
  type TerminalLocation,
} from "./terminalRequest";
import { useNowMinuteMs } from "./useNowMinuteMs";

type Ref = Pick<TerminalSummary, "threadId" | "terminalId">;
const sessionKey = ({ threadId, terminalId }: Ref) => JSON.stringify([threadId, terminalId]);
const title = terminalTitle;

function NewSession({
  machine,
  initial,
  onCreated,
  cancel,
}: {
  machine: ForkMachine;
  initial: string;
  onCreated: (ref: Ref) => void;
  cancel: () => void;
}) {
  const create = useAtomCommand(forkMachines.createTerminal, { reportFailure: false });
  const now = useNowMinuteMs();
  const accounts = machine.settings
    ? accountGroups({ machines: [machine], settings: machine.settings, now })
        .filter((group) => group.driver === "claudeAgent" || group.driver === "codex")
        .flatMap((group) =>
          group.rows
            .filter((row) => row.newest.enabled)
            .map((row) => ({
              label: group.name + " · " + row.name,
              key: "account/" + row.instanceId,
              command: group.driver === "claudeAgent" ? "claude" : "codex",
              instanceId: row.instanceId,
            })),
        )
    : [];
  return (
    <TerminalForm
      initial={initial}
      home={machine.config?.homeDirectory}
      machineName={machine.label}
      accounts={accounts}
      cancel={cancel}
      launch={async (input) => {
        const result = await create({ environmentId: machine.environmentId, input });
        if (result._tag === "Success") {
          onCreated(result.value);
          return undefined;
        }
        const problem = squashAtomCommandFailure(result);
        return problem instanceof Error
          ? problem.message
          : "Could not start the terminal. Check the connection.";
      }}
    />
  );
}

function LiveSession({
  environmentId,
  session,
  canChange,
  canRename,
  forget,
}: {
  environmentId: EnvironmentId;
  session: TerminalSummary;
  canChange: boolean;
  canRename: boolean;
  forget: () => void;
}) {
  const [action, setAction] = useState<"rename" | "close" | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const rename = useAtomCommand(forkMachines.renameTerminal, { reportFailure: false });
  const close = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const threadId = ThreadId.make(session.threadId);
  const threadRef = { environmentId, threadId };
  const thread = useThreadShell(threadRef);
  const { terminalId } = session;
  const confirm = async () => {
    if (!canChange || busy || !action || (action === "rename" && !canRename)) return;
    setBusy(true);
    setError("");
    try {
      const result =
        action === "close"
          ? await close({ environmentId, input: { threadId, terminalId } })
          : await rename({ environmentId, input: { threadId, terminalId, name: draft.trim() } });
      if (result._tag !== "Success") {
        const cause = squashAtomCommandFailure(result);
        setError(cause instanceof Error ? cause.message : "The terminal could not be updated.");
      } else {
        if (action === "close") forget();
        setAction(null);
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not reach this machine.");
    }
    setBusy(false);
  };
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{title(session)}</div>
          <div dir="ltr" className="truncate text-muted-foreground">
            {session.worktreePath ?? session.cwd}
          </div>
        </div>
        {thread ? (
          <Link
            className="max-w-36 truncate text-primary underline"
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(threadRef)}
            onClick={hideTerminals}
          >
            Open chat · {thread.title}
          </Link>
        ) : null}
        {canChange && !action ? (
          <>
            {canRename ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDraft(title(session));
                  setAction("rename");
                }}
              >
                Rename
              </Button>
            ) : null}
            <Button size="sm" variant="ghost-destructive" onClick={() => setAction("close")}>
              Close terminal
            </Button>
          </>
        ) : null}
      </div>
      {action && canChange ? (
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          {action === "rename" ? (
            <Input
              className="min-w-32 flex-1"
              aria-label="Terminal name"
              maxLength={80}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          ) : (
            <p className="min-w-32 flex-1 text-sm wrap-anywhere">
              Close {title(session)}? This ends the shell and any running commands.
            </p>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setError("");
              setAction(null);
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant={action === "close" ? "destructive" : "default"}
            disabled={busy || (action === "rename" && !draft.trim())}
            onClick={() => void confirm()}
          >
            {action === "close" ? "End session" : "Save name"}
          </Button>
          {error ? (
            <div role="alert" className="w-full text-sm text-destructive">
              {error}
            </div>
          ) : null}
        </div>
      ) : null}
      <div data-manager-terminal className="relative min-h-0 flex-1 overflow-hidden">
        <TerminalViewport
          attachOnly
          advancedTypography={advancedTypography}
          threadRef={threadRef}
          threadId={threadId}
          terminalId={terminalId}
          terminalLabel={title(session)}
          cwd={session.cwd}
          worktreePath={session.worktreePath}
          onSessionExited={() => {}}
          visible
          autoFocus
          keybindings={keybindings}
        />
      </div>
    </div>
  );
}

function MachineSessions({
  machine,
  folder,
}: {
  machine: ForkMachine;
  folder?: string | undefined;
}) {
  const { environmentId } = machine;
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canChange = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canCreate = useTerminalCreation(environmentId);
  const canRename =
    useAtomValue(forkMachines.renameTerminal.permissionAtom(environmentId)) && canCreate;
  const known = useKnownTerminalSessions({ environmentId, threadId: null });
  const sessions = (known ?? []).flatMap((session) => session.state.summary ?? []);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(Boolean(folder));
  const current = sessions.find((item) => sessionKey(item) === selected);
  if (!machine.online)
    return <p className="p-4 text-sm">Reconnect to {machine.label} to manage its terminals.</p>;
  if (!canRead)
    return <p className="p-4 text-sm">Terminal access is unavailable on {machine.label}.</p>;
  const showNew = creating && canCreate;
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t sm:flex-row">
      <div className="flex max-h-40 min-h-0 shrink-0 flex-col border-b p-2 sm:max-h-none sm:w-56 sm:border-r sm:border-b-0">
        {canCreate ? (
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <PlusIcon />
            New terminal
          </Button>
        ) : null}
        <div className="mt-2 flex min-h-0 flex-col gap-1 overflow-y-auto">
          {known === null ? (
            <p className="p-2 text-xs text-muted-foreground">Loading terminals…</p>
          ) : !sessions.length ? (
            <p className="p-2 text-xs text-muted-foreground">No terminals on {machine.label}.</p>
          ) : null}
          {sessions.map((item) => (
            <Button
              key={sessionKey(item)}
              variant={!showNew && item === current ? "secondary" : "ghost"}
              size="multiline"
              aria-pressed={!showNew && item === current}
              onClick={() => {
                setSelected(sessionKey(item));
                setCreating(false);
              }}
            >
              <span className="grid min-w-0 flex-1 text-left">
                <span className="truncate">{title(item)}</span>
                <span className="truncate text-xs text-muted-foreground" dir="ltr">
                  {item.worktreePath ?? item.cwd}
                </span>
                <span className="text-xs text-muted-foreground">
                  {item.status}
                  {item.hasRunningSubprocess ? " · command running" : ""}
                </span>
              </span>
            </Button>
          ))}
        </div>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">
        {showNew ? (
          <NewSession
            machine={machine}
            initial={folder ?? machine.config?.homeDirectory ?? "~"}
            cancel={() => setCreating(false)}
            onCreated={(ref) => {
              setSelected(sessionKey(ref));
              setCreating(false);
            }}
          />
        ) : current ? (
          <LiveSession
            key={sessionKey(current)}
            session={current}
            environmentId={environmentId}
            canRename={canRename}
            canChange={canChange}
            forget={() => setSelected(null)}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
            <SquareTerminalIcon className="size-7" />
            {selected
              ? "This terminal isn't listed on this machine."
              : "Choose a terminal to view its output."}
            <p>Closing this window leaves your sessions running.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function Manager({ location }: { location: TerminalLocation | null }) {
  const machines = useForkMachines();
  const [active, setActive] = useState(location?.environmentId);
  const current = active
    ? machines.find((m) => m.environmentId === active)
    : (machines.find((m) => m.online) ?? machines[0]);
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        if (
          details.reason === "escape-key" &&
          (details.event.target as HTMLElement | null)?.closest?.("[data-manager-terminal]")
        ) {
          details.cancel();
          return;
        }
        hideTerminals();
      }}
    >
      <DialogPopup
        className="flex h-[82dvh] w-[94vw] max-w-6xl flex-col overflow-hidden"
        bottomStickOnMobile={false}
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-3 pr-8">
            <DialogTitle>{terminalsLabel}</DialogTitle>
            <Select
              value={current?.environmentId ?? ""}
              onValueChange={(value) => {
                const machine = machines.find((m) => m.environmentId === value);
                if (machine) setActive(machine.environmentId);
              }}
            >
              <SelectTrigger size="sm" aria-label="Machine">
                <SelectValue>{current?.label ?? "Select machine"}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {machines.map((m) => (
                  <SelectItem value={m.environmentId} key={m.environmentId}>
                    {m.label}
                    {m.online ? "" : " (offline)"}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </DialogHeader>
        {current ? (
          <MachineSessions
            key={current.environmentId}
            machine={current}
            folder={location?.environmentId === current.environmentId ? location.cwd : undefined}
          />
        ) : (
          <p className="p-4 text-sm">Select a connected machine to view terminals.</p>
        )}
      </DialogPopup>
    </Dialog>
  );
}

export default function TerminalManager() {
  const location = useTerminalRequest((state) => state.location);
  if (location === undefined) return null;
  return (
    <DialogWindow onWindowClosed={hideTerminals}>
      <Manager location={location} />
    </DialogWindow>
  );
}
