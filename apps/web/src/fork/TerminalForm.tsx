import { folderPath } from "@t3tools/client-runtime/fork/fileLocation";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ForkTerminalCreate } from "@t3tools/contracts/fork/rpc";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";

export function TerminalForm({
  initial,
  home,
  machineName,
  accounts,
  launch,
  cancel,
}: {
  initial: string;
  home: string | undefined;
  machineName: string;
  accounts: ReadonlyArray<{
    label: string;
    key: string;
    command: string;
    instanceId: ProviderInstanceId;
  }>;
  launch: (input: typeof ForkTerminalCreate.Type) => Promise<string | undefined>;
  cancel: () => void;
}) {
  const [name, setName] = useState("");
  const [location, setLocation] = useState(initial);
  const [shell, setShell] = useState("");
  const [command, setCommand] = useState("");
  const [mode, setMode] = useState("shell");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const cwd = folderPath(location, home);
  const account = accounts.find((entry) => entry.key === mode);
  const options = [
    { key: "shell", label: "Shell" },
    { key: "command", label: "Custom command" },
    ...accounts,
  ];
  const choice = options.find((item) => item.key === mode);
  const start = async () => {
    if (!cwd || busy || !choice || (mode === "command" && !command.trim())) return;
    setBusy(true);
    setError("");
    try {
      const problem = await launch({
        cwd,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(mode === "shell" && shell.trim() ? { shell: shell.trim() } : {}),
        ...(mode === "command" ? { command } : {}),
        ...(account ? { command: account.command, providerInstanceId: account.instanceId } : {}),
      });
      if (problem) setError(problem);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not reach this machine.");
    }
    setBusy(false);
  };
  return (
    <div className="mx-auto grid w-full max-w-lg gap-4 p-5">
      <h3 className="font-medium">New terminal on {machineName}</h3>
      <div className="grid gap-1.5">
        <Label htmlFor="new-terminal-name">Name (optional)</Label>
        <Input
          id="new-terminal-name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          placeholder="Terminal name"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="terminal-location">Working folder</Label>
        <Input
          id="terminal-location"
          dir="ltr"
          spellCheck={false}
          value={location}
          onChange={(e) => setLocation(e.target.value)}
        />
        {!cwd ? (
          <p className="text-xs text-destructive">Enter an absolute path or ~/folder.</p>
        ) : null}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="terminal-program">Start</Label>
        <Select
          value={mode}
          onValueChange={(value) => {
            if (typeof value === "string") setMode(value);
          }}
        >
          <SelectTrigger id="terminal-program" aria-label="Start">
            <SelectValue>{choice?.label ?? "Choose a program"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {options.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {mode === "shell" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="shell-binary">Shell executable (optional)</Label>
          <Input
            id="shell-binary"
            maxLength={1024}
            dir="ltr"
            spellCheck={false}
            value={shell}
            placeholder="Machine default"
            onChange={(e) => setShell(e.target.value)}
          />
        </div>
      ) : null}
      {mode === "command" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="start-command">Command to run on {machineName}</Label>
          <Input
            id="start-command"
            maxLength={8192}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Leave secrets out of commands and shell history.
          </p>
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="text-sm text-destructive">
          {error}
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button
          disabled={busy || !cwd || !choice || (mode === "command" && !command.trim())}
          onClick={() => void start()}
        >
          {busy
            ? "Starting…"
            : mode === "command"
              ? "Run command"
              : account
                ? "Start account session"
                : "Start shell"}
        </Button>
      </div>
    </div>
  );
}
