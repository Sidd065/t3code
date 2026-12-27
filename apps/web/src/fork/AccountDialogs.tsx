import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { changeAccount } from "@t3tools/client-runtime/fork/claudeToken";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import { type FormEvent, useState } from "react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { openMoveThreadsDialog } from "./moveThreadsRequest";
import { useWriteToMachines } from "./state";

function useAccountMutation() {
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const writeTo = useWriteToMachines();
  return (
    row: ForkAccountRow,
    mutation: (
      place: ForkAccountRow["places"][number],
    ) => Parameters<typeof mutate>[0]["input"]["providerInstanceMutation"],
  ) =>
    writeTo(
      row.places.map((place) => ({ ...place.machine, place })),
      ({ environmentId, place }) =>
        mutate({ environmentId, input: { patch: {}, providerInstanceMutation: mutation(place) } }),
    );
}

export function RenameAccountDialog({
  row,
  onClose,
}: {
  readonly row: ForkAccountRow;
  readonly onClose: () => void;
}) {
  const change = useAccountMutation();
  const [name, setName] = useState(row.name);
  const [isSaving, setIsSaving] = useState(false);
  const displayName = name.trim();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (displayName === "") return;
    setIsSaving(true);
    const isSaved = await change(row, (place) => changeAccount(row, place, { displayName }));
    setIsSaving(false);
    if (isSaved) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <form className="contents" onSubmit={(event) => void save(event)}>
          <DialogHeader>
            <DialogTitle>Rename account</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              autoFocus
              value={name}
              aria-label="Name of the account"
              onChange={(event) => setName(event.target.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving || displayName === ""} aria-busy={isSaving}>
              {isSaving ? <Spinner /> : null}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function RemoveAccountDialog({
  row,
  threads,
  onClose,
}: {
  readonly row: ForkAccountRow;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onClose: () => void;
}) {
  const change = useAccountMutation();
  const [isRemoving, setIsRemoving] = useState(false);
  const working = threads.filter(({ runtime }) => threadRuntimeIsActive(runtime)).length;
  const remove = async () => {
    setIsRemoving(true);
    const isRemoved = await change(row, () => ({
      operation: "remove",
      instanceId: row.instanceId,
    }));
    setIsRemoving(false);
    if (isRemoved) onClose();
  };
  const count = threads.length === 1 ? "1 thread runs" : `${threads.length} threads run`;
  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Remove ${row.name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {threads.length > 0
              ? `${count} on it${working > 0 ? `, and ${working} of them ${working === 1 ? "is" : "are"} working` : ""}. Move them to another account first.`
              : row.places.length > 1
                ? "It goes from all your machines, together with its token. Its conversations stay."
                : "Its token goes from this machine. Its conversations stay."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {threads.length > 0 ? (
            <Button
              onClick={() => {
                onClose();
                openMoveThreadsDialog({ type: "account", row });
              }}
            >
              Move its threads…
            </Button>
          ) : (
            <Button
              variant="destructive"
              disabled={isRemoving}
              aria-busy={isRemoving}
              onClick={() => void remove()}
            >
              {isRemoving ? <Spinner /> : null}
              Remove
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
