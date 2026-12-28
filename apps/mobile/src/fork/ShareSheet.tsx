import { useAtomValue } from "@effect/atom-react";
import {
  DIRECT_NEEDS,
  directWarning,
  NEW_SHARE,
  type NewShare,
  NO_LINKS,
  SHARE_RIGHTS,
  SHARE_SHOWS,
  SHARE_TIMES,
  shareName,
  sharingProblem,
} from "@t3tools/client-runtime/fork/shares";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  FORK_SHARE_LABEL_MAX_LENGTH,
  type ForkShareRights,
  type ForkShareShows,
} from "@t3tools/contracts/fork/shares";
import { guestsMayReach } from "@t3tools/shared/fork/shares";
import { useState } from "react";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import * as Dialog from "../components/ui/Dialog";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { ListInputRow } from "../components/ui/ListInputRow";
import { ListRow } from "../components/ui/ListRow";
import { ListSection } from "../components/ui/ListSection";
import { Sheet } from "../components/ui/Sheet";
import type { SheetPage } from "../components/ui/Sheet.types";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { useThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { Hint } from "./Hint";
import { forkMachines } from "./machines";
import { ShareLink, useShareLines } from "./ShareLink";
import { useForkMachines } from "./state";

const TITLE = "Share this thread";

function Choices<Value extends string>({
  title,
  choices,
  value,
  onChange,
  notes = {},
  warning,
}: {
  readonly title: string;
  readonly choices: Readonly<Record<Value, { readonly label: string; readonly detail: string }>>;
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** Why a choice cannot be picked. */
  readonly notes?: Partial<Record<Value, string>>;
  readonly warning?: string | undefined;
}) {
  return (
    <ListSection title={title} problem={warning} separated>
      {(Object.keys(choices) as Value[]).map((choice) => (
        <ListChoiceRow
          key={choice}
          label={choices[choice].label}
          description={notes[choice] ?? choices[choice].detail}
          selected={choice === value}
          disabled={notes[choice] !== undefined}
          onPress={() => onChange(choice)}
        />
      ))}
    </ListSection>
  );
}

function NewLink({
  threadTitle,
  machineName,
  mayGoDirect,
  share,
  onChange,
}: {
  readonly threadTitle: string | undefined;
  readonly machineName: string;
  readonly mayGoDirect: boolean;
  readonly share: NewShare;
  readonly onChange: (next: Partial<NewShare>) => void;
}) {
  return (
    <SheetFormScrollView>
      {threadTitle === undefined ? null : <Hint>{threadTitle}</Hint>}
      <ListSection footer="To tell your links apart.">
        <ListInputRow
          label="For whom"
          placeholder="Optional"
          value={share.label}
          returnKeyType="done"
          onChangeText={(label) => onChange({ label: label.slice(0, FORK_SHARE_LABEL_MAX_LENGTH) })}
        />
      </ListSection>
      <Choices<ForkShareRights>
        title="They can"
        choices={SHARE_RIGHTS}
        value={share.rights}
        onChange={(rights) => onChange({ rights })}
        warning={share.rights === "direct" ? directWarning(machineName) : undefined}
        {...(mayGoDirect ? {} : { notes: { direct: DIRECT_NEEDS } })}
      />
      <Choices<ForkShareShows>
        title="They see"
        choices={SHARE_SHOWS}
        value={share.shows}
        onChange={(shows) => onChange({ shows })}
      />
      <ListSection>
        <ListRow
          label="The link works"
          detail={SHARE_TIMES.find(({ minutes }) => minutes === share.minutes)?.label ?? ""}
          onPress={() =>
            void Dialog.choose(
              "The link works",
              SHARE_TIMES.map(({ label, minutes }) => ({
                text: label,
                onPress: () => onChange({ minutes }),
              })),
            )
          }
        />
      </ListSection>
    </SheetFormScrollView>
  );
}

/** The links that show a thread to people without the app. */
export function ShareSheet({
  thread,
  onClose,
}: {
  readonly thread: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId } = thread;
  const machine = useForkMachines().find((other) => other.environmentId === environmentId);
  const shares = useAtomValue(forkMachines.sharesAtom(environmentId));
  const links = useAtomValue(forkMachines.threadLinksAtom(thread));
  const shell = useThreadShell(thread);
  const create = useAtomCommand(forkMachines.createShare, { reportFailure: false });
  const lines = useShareLines();
  const [isOpen, setIsOpen] = useState(true);
  const [isMaking, setIsMaking] = useState(false);
  const [share, setShare] = useState<NewShare>(NEW_SHARE);
  /** What lies over the list: the form, or the link with this id. */
  const [page, setPage] = useState<{ readonly linkId: string | null } | null>(null);
  const [hasStarted, setHasStarted] = useState(false);
  const problem = sharingProblem(machine, shares);

  // A thread without links starts with the form, as soon as it is known that it has none.
  if (!hasStarted && shares !== null) {
    setHasStarted(true);
    if (links.length === 0) setPage({ linkId: null });
  }

  const make = async () => {
    setIsMaking(true);
    const label = share.label.trim();
    const result = await create({ environmentId, input: { ...share, label, threadId } });
    setIsMaking(false);
    if (result._tag === "Success") {
      setShare(NEW_SHARE);
      setPage({ linkId: result.value.id });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert("The link was not made", error instanceof Error ? error.message : "Try again.");
  };

  const back = () => setPage(null);
  const pages: SheetPage[] = [];
  // A link that has ended leaves its page, so that the list says that it is gone.
  const link = links.find(({ id }) => id === page?.linkId);
  if (problem === null && machine !== undefined && page?.linkId === null) {
    pages.push({
      key: "new",
      title: links.length === 0 ? TITLE : "New link",
      onBack: () => (links.length === 0 ? setIsOpen(false) : back()),
      confirm: { label: "Create", loading: isMaking, onPress: () => void make() },
      children: (
        <NewLink
          threadTitle={shell?.title}
          machineName={machine.label}
          mayGoDirect={shell !== null && guestsMayReach(machine.providers, shell.modelSelection)}
          share={share}
          onChange={(next) => setShare((before) => ({ ...before, ...next }))}
        />
      ),
    });
  }
  if (problem === null && link !== undefined) {
    pages.push({
      key: link.id,
      title: shareName(link),
      onBack: back,
      children: <ShareLink environmentId={environmentId} link={link} />,
    });
  }

  return (
    <Sheet
      title={TITLE}
      open={isOpen}
      onClose={onClose}
      dismissDisabled={isMaking}
      fullHeight
      pages={pages}
    >
      <SheetFormScrollView>
        {shell === null ? null : <Hint>{shell.title}</Hint>}
        {problem !== null ? (
          <Hint>{problem}</Hint>
        ) : shares === null ? (
          <AppActivityIndicator />
        ) : (
          <>
            {links.length === 0 ? (
              <Hint>{NO_LINKS}</Hint>
            ) : (
              <ListSection separated>
                {links.map((other) => (
                  <ListRow
                    key={other.id}
                    label={shareName(other)}
                    description={lines(other).join("\n")}
                    onPress={() => setPage({ linkId: other.id })}
                  />
                ))}
              </ListSection>
            )}
            <ListSection>
              <ListActionRow
                icon="plus"
                label="New link…"
                onPress={() => setPage({ linkId: null })}
              />
            </ListSection>
          </>
        )}
      </SheetFormScrollView>
    </Sheet>
  );
}
