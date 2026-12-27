import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import {
  accountNameProblem,
  claudeTokenProblem,
  cleanToken,
  newClaudeAccountId,
  saveClaudeToken,
} from "@t3tools/client-runtime/fork/claudeToken";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { Keyboard } from "react-native";

import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { ListInputRow } from "../components/ui/ListInputRow";
import { ListSection } from "../components/ui/ListSection";
import { Sheet } from "../components/ui/Sheet";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useWriteToMachines } from "./state";

/** Adds a Claude account by its setup token, or gives one a new token, on all machines at once. */
export function ClaudeTokenSheet({
  machines,
  row,
  names = [],
  onClose,
}: {
  readonly machines: ReadonlyArray<ForkMachine>;
  /** The account that gets a new token. Without one, the sheet adds an account. */
  readonly row?: ForkAccountRow | undefined;
  /** The names that a new account cannot have. */
  readonly names?: ReadonlyArray<string>;
  readonly onClose: () => void;
}) {
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const writeTo = useWriteToMachines();
  const [name, setName] = useState(row?.name ?? "");
  const [token, setToken] = useState("");
  const [left, setLeft] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [hasTried, setHasTried] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isOpen, setIsOpen] = useState(true);

  const isOnMachine = ({ environmentId, canManage }: ForkMachine) =>
    canManage && !left.has(environmentId);
  const targets = machines.filter(isOnMachine);
  const nameProblem = accountNameProblem(name, names);
  const tokenProblem = claudeTokenProblem(cleanToken(token));

  const save = async () => {
    setHasTried(true);
    if (nameProblem !== null || tokenProblem !== null || targets.length === 0) return;
    Keyboard.dismiss();
    setIsSaving(true);
    const instanceId = row?.instanceId ?? newClaudeAccountId(name, machines);
    const isSaved = await writeTo(targets, ({ environmentId }) =>
      mutate({
        environmentId,
        input: {
          patch: {},
          providerInstanceMutation: saveClaudeToken({
            instanceId,
            name,
            token: cleanToken(token),
            place: row?.places.find(({ machine }) => machine.environmentId === environmentId),
          }),
        },
      }),
    );
    setIsSaving(false);
    if (isSaved) setIsOpen(false);
  };
  const toggle = (environmentId: EnvironmentId) =>
    setLeft((before) => {
      const next = new Set(before);
      if (!next.delete(environmentId)) next.add(environmentId);
      return next;
    });

  return (
    <Sheet
      title={row === undefined ? "Add a Claude account" : `New token for ${row.name}`}
      open={isOpen}
      onClose={onClose}
      fullHeight
      dismissDisabled={isSaving}
      confirm={{
        label: row === undefined ? "Add" : "Save",
        disabled: targets.length === 0,
        loading: isSaving,
        onPress: () => void save(),
      }}
    >
      <SheetFormScrollView>
        <ListSection
          separated
          problem={hasTried ? (nameProblem ?? tokenProblem ?? undefined) : undefined}
          footer="Run `claude setup-token` on any computer, sign in with the account, and paste the token it prints."
        >
          {row === undefined ? (
            <ListInputRow
              label="Name"
              value={name}
              placeholder="Personal"
              autoFocus
              disabled={isSaving}
              onChangeText={setName}
            />
          ) : null}
          <ListInputRow
            label="Token"
            value={token}
            placeholder="sk-ant-oat01-…"
            keyboard="verbatim"
            secret
            saving={isSaving}
            disabled={isSaving}
            onChangeText={setToken}
          />
        </ListSection>
        {machines.length > 1 ? (
          <ListSection title="On these machines" separated>
            {machines.map((machine) => (
              <ListChoiceRow
                key={machine.environmentId}
                label={machine.label}
                {...(machine.canManage ? {} : { description: "No permission" })}
                multiple
                selected={isOnMachine(machine)}
                disabled={isSaving || !machine.canManage}
                onPress={() => toggle(machine.environmentId)}
              />
            ))}
          </ListSection>
        ) : null}
      </SheetFormScrollView>
    </Sheet>
  );
}
