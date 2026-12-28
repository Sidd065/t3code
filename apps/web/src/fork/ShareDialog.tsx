import { useAtomValue } from "@effect/atom-react";
import type { ForkMachine } from "@t3tools/client-runtime/fork/machines";
import {
  DIRECT_NEEDS,
  directWarning,
  NEW_SHARE,
  type NewShare,
  SHARE_RIGHTS,
  SHARE_SHOWS,
  SHARE_TIMES,
} from "@t3tools/client-runtime/fork/shares";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  FORK_SHARE_LABEL_MAX_LENGTH,
  type ForkShare,
  type ForkShareRights,
  type ForkShareShows,
} from "@t3tools/contracts/fork/shares";
import { guestsMayReach } from "@t3tools/shared/fork/shares";
import { type FormEvent, type ReactNode, useState } from "react";

import { Button } from "../components/ui/button";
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
import { Radio, RadioGroup } from "../components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { useThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { ShareLinkRow, useCopyShareLink } from "./ShareLinkRow";
import { forkMachines, useForkMachines } from "./state";

function Choices<Value extends string>({
  title,
  choices,
  value,
  onChange,
  notes = {},
}: {
  readonly title: string;
  readonly choices: Readonly<Record<Value, { readonly label: string; readonly detail: string }>>;
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** Why a choice cannot be picked. */
  readonly notes?: Partial<Record<Value, string>>;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{title}</legend>
      <RadioGroup value={value} onValueChange={(next) => onChange(next as Value)}>
        {(Object.keys(choices) as Value[]).map((choice) => (
          <label key={choice} className="flex items-start gap-2">
            <Radio value={choice} disabled={notes[choice] !== undefined} className="mt-0.5" />
            <span className="flex flex-col">
              <span className="text-sm">{choices[choice].label}</span>
              <span className="text-xs text-muted-foreground">
                {notes[choice] ?? choices[choice].detail}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

function NewLink({
  threadRef,
  machine,
  onMade,
  onCancel,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly machine: ForkMachine;
  readonly onMade: () => void;
  readonly onCancel: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const thread = useThreadShell(threadRef);
  const create = useAtomCommand(forkMachines.createShare, { reportFailure: false });
  const { copyToClipboard } = useCopyShareLink();
  const [share, setShare] = useState<NewShare>(NEW_SHARE);
  const change = (next: Partial<NewShare>) => setShare((before) => ({ ...before, ...next }));
  const [isMaking, setIsMaking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mayGoDirect = thread !== null && guestsMayReach(machine.providers, thread.modelSelection);

  const make = async (event: FormEvent) => {
    event.preventDefault();
    setIsMaking(true);
    setProblem(null);
    const label = share.label.trim();
    const result = await create({ environmentId, input: { ...share, label, threadId } });
    setIsMaking(false);
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      setProblem(error instanceof Error ? error.message : "The link was not made. Try again.");
      return;
    }
    copyToClipboard(result.value.url);
    toastManager.add({
      type: "success",
      title: label === "" ? "Link copied" : `Link for ${label} copied`,
    });
    onMade();
  };

  return (
    <form className="contents" onSubmit={(event) => void make(event)}>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="share-label">For whom</Label>
            <Input
              id="share-label"
              autoFocus
              value={share.label}
              maxLength={FORK_SHARE_LABEL_MAX_LENGTH}
              placeholder="Optional, to tell your links apart"
              onChange={(event) => change({ label: event.target.value })}
            />
          </div>
          <Choices<ForkShareRights>
            title="They can"
            choices={SHARE_RIGHTS}
            value={share.rights}
            onChange={(rights) => change({ rights })}
            {...(mayGoDirect ? {} : { notes: { direct: DIRECT_NEEDS } })}
          />
          {share.rights === "direct" ? (
            <p role="alert" className="text-sm text-warning-foreground">
              {directWarning(machine.label)}
            </p>
          ) : null}
          <Choices<ForkShareShows>
            title="They see"
            choices={SHARE_SHOWS}
            value={share.shows}
            onChange={(shows) => change({ shows })}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">The link works</span>
            <Select value={share.minutes} onValueChange={(minutes) => change({ minutes })}>
              <SelectTrigger size="sm" className="w-auto" aria-label="How long the link works">
                <SelectValue>
                  {(picked: number | null) =>
                    SHARE_TIMES.find(({ minutes }) => minutes === picked)?.label
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {SHARE_TIMES.map(({ label, minutes }) => (
                  <SelectItem key={label} value={minutes}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          {problem === null ? null : (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={isMaking} aria-busy={isMaking}>
          {isMaking ? <Spinner /> : null}
          Create and copy
        </Button>
      </DialogFooter>
    </form>
  );
}

function Message({ onClose, children }: { readonly onClose: () => void; children: ReactNode }) {
  return (
    <>
      <DialogPanel>
        <p className="text-sm text-muted-foreground">{children}</p>
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}

function Links({
  threadRef,
  machine,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly machine: ForkMachine;
  readonly onClose: () => void;
}) {
  const links: ReadonlyArray<ForkShare> = useAtomValue(forkMachines.threadLinksAtom(threadRef));
  const [isAdding, setIsAdding] = useState(links.length === 0);

  if (isAdding) {
    return (
      <NewLink
        threadRef={threadRef}
        machine={machine}
        onMade={() => setIsAdding(false)}
        onCancel={() => (links.length === 0 ? onClose() : setIsAdding(false))}
      />
    );
  }
  return (
    <>
      <DialogPanel>
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">No link leads to this thread.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {links.map((link) => (
              <li key={link.id} className="py-3 first:pt-0 last:pb-0">
                <ShareLinkRow environmentId={machine.environmentId} link={link} />
              </li>
            ))}
          </ul>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={() => setIsAdding(true)}>
          New link…
        </Button>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    </>
  );
}

function ShareContent({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { environmentId } = threadRef;
  const machine = useForkMachines().find((other) => other.environmentId === environmentId);
  const shares = useAtomValue(forkMachines.sharesAtom(environmentId));

  if (machine === undefined || !machine.online) {
    return (
      <Message onClose={onClose}>
        The machine of this thread is not connected, so its links are not known.
      </Message>
    );
  }
  if (shares === null) {
    return (
      <DialogPanel>
        <Spinner />
      </DialogPanel>
    );
  }
  if (shares.host === null) {
    return (
      <Message onClose={onClose}>
        {`Nobody could open a link, because ${machine.label} has no address for guests.`}
      </Message>
    );
  }
  return <Links threadRef={threadRef} machine={machine} onClose={onClose} />;
}

/** The links that show a thread to people without the app. */
export function ShareDialog({
  threadRef,
  onClose,
  otherwise,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
  /** T3 Code's own dialog, for a machine without the fork. */
  readonly otherwise: ReactNode;
}) {
  const canShare = useAtomValue(forkMachines.canShareAtom(threadRef.environmentId));
  const title = useThreadShell(threadRef)?.title;
  if (!canShare) return otherwise;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Share this thread</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        <ShareContent threadRef={threadRef} onClose={onClose} />
      </DialogPopup>
    </Dialog>
  );
}
