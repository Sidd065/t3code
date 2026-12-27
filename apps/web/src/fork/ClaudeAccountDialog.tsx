import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import {
  claudeTokenProblem,
  cleanToken,
  newClaudeAccountId,
  saveClaudeToken,
} from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import { type FormEvent, useState } from "react";

import { SecretInput } from "../components/settings/SecretInput";
import { FieldProblem } from "../components/settings/SettingsItemRow";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useWriteToMachines } from "./state";

/** Adds a Claude account by its setup token, or gives one a new token, on all machines at once. */
export function ClaudeAccountDialog({
  machines,
  row,
  names = [],
  onClose,
}: {
  readonly machines: ReadonlyArray<ForkMachine>;
  /** The account that gets a new token. Without one, the dialog adds an account. */
  readonly row?: ForkAccountRow;
  readonly names?: ReadonlyArray<string>;
  readonly onClose: () => void;
}) {
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const [name, setName] = useState(row?.name ?? "");
  const [token, setToken] = useState("");
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [hasTried, setHasTried] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const targets = machines.filter(
    ({ environmentId, canManage }) => canManage && !left.has(environmentId),
  );
  const nameProblem =
    name.trim() === ""
      ? "Give the account a name."
      : row === undefined && names.includes(name.trim())
        ? "Another account has this name."
        : null;
  const tokenProblem = claudeTokenProblem(cleanToken(token));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setHasTried(true);
    if (nameProblem !== null || tokenProblem !== null || targets.length === 0) return;
    setIsSaving(true);
    const instanceId = row?.instanceId ?? newClaudeAccountId(name, machines);
    const isSaved = await writeTo(targets, (machine) =>
      mutate({
        environmentId: machine.environmentId,
        input: {
          patch: {},
          providerInstanceMutation: saveClaudeToken({
            instanceId,
            name,
            token: cleanToken(token),
            place: row?.places.find(
              (place) => place.machine.environmentId === machine.environmentId,
            ),
          }),
        },
      }),
    );
    setIsSaving(false);
    if (!isSaved) return;
    toastManager.add({
      type: "success",
      title: row === undefined ? `Added ${name.trim()}` : `${name.trim()} has its new token`,
    });
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <form className="contents" onSubmit={(event) => void save(event)}>
          <DialogHeader>
            <DialogTitle>
              {row === undefined ? "Add a Claude account" : `New token for ${row.name}`}
            </DialogTitle>
            <DialogDescription>
              Run <code>claude setup-token</code> on any computer, sign in with the account, and
              paste the token it prints.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              {row === undefined ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="claude-account-name">Name</Label>
                  <Input
                    id="claude-account-name"
                    autoFocus
                    value={name}
                    placeholder="Personal"
                    aria-invalid={hasTried && nameProblem !== null}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <FieldProblem>{hasTried ? nameProblem : null}</FieldProblem>
                </div>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="claude-account-token">Token</Label>
                <SecretInput
                  id="claude-account-token"
                  autoFocus={row !== undefined}
                  value={token}
                  placeholder="sk-ant-oat01-…"
                  aria-invalid={hasTried && tokenProblem !== null}
                  onChange={(event) => setToken(event.target.value)}
                />
                <FieldProblem>{hasTried ? tokenProblem : null}</FieldProblem>
              </div>
              {machines.length > 1 ? (
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1.5 text-sm font-medium">On these machines</legend>
                  {machines.map(({ environmentId, label, canManage }) => (
                    <label key={environmentId} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={canManage && !left.has(environmentId)}
                        disabled={!canManage}
                        onCheckedChange={(checked) =>
                          setLeft((before) => {
                            const next = new Set(before);
                            if (checked === true) next.delete(environmentId);
                            else next.add(environmentId);
                            return next;
                          })
                        }
                      />
                      {canManage ? label : `${label} (no permission)`}
                    </label>
                  ))}
                </fieldset>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving || targets.length === 0} aria-busy={isSaving}>
              {isSaving ? <Spinner /> : null}
              {row === undefined ? "Add account" : "Save token"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
