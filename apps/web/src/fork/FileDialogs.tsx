import type { NameRequest, TakenAnswer } from "@t3tools/client-runtime/fork/fileCalls";
import type { FileQuestion } from "@t3tools/client-runtime/fork/files";
import { type FormEvent, useState } from "react";
import { create } from "zustand";

import { DialogWindow } from "../components/DialogWindow";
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
import { Spinner } from "../components/ui/spinner";

interface TakenRequest {
  readonly question: FileQuestion;
  readonly canSkip: boolean;
  readonly answer: (answer: TakenAnswer) => void;
}

/** A question that comes while another one is open waits for it. */
const useRequests = create<{ readonly requests: ReadonlyArray<NameRequest | TakenRequest> }>(
  () => ({ requests: [] }),
);

const add = (request: NameRequest | TakenRequest) =>
  useRequests.setState(({ requests }) => ({ requests: [...requests, request] }));

const closeFirst = () => useRequests.setState(({ requests }) => ({ requests: requests.slice(1) }));

export const askForName: (request: NameRequest) => void = add;

export const askTaken = (question: FileQuestion, canSkip: boolean) =>
  new Promise<TakenAnswer>((answer) => add({ question, canSkip, answer }));

function NameDialog({ request, onClose }: { request: NameRequest; onClose: () => void }) {
  const { title, hint, name, selected, action, submit } = request;
  const [typed, setTyped] = useState(name);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    const wrong = await submit(typed);
    setIsSaving(false);
    if (wrong === null) onClose();
    else setProblem(wrong);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{hint}</DialogDescription>
        </DialogHeader>
        <form className="contents" onSubmit={(event) => void save(event)}>
          <DialogPanel>
            <Input
              autoFocus
              dir="auto"
              aria-label="Name"
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              aria-invalid={problem !== null}
              onFocus={({ currentTarget }) => {
                if (typed === name) currentTarget.setSelectionRange(0, selected);
              }}
              onChange={({ target }) => {
                setTyped(target.value);
                setProblem(null);
              }}
            />
            {problem === null ? null : (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {problem}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSaving || typed.trim() === "" || typed === name}
              aria-busy={isSaving}
            >
              {isSaving ? <Spinner /> : null}
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function TakenDialog({ request, onClose }: { request: TakenRequest; onClose: () => void }) {
  const { question, canSkip, answer } = request;
  const give = (given: TakenAnswer) => {
    answer(given);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : give(null))}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{question.title}</DialogTitle>
          <DialogDescription>{question.message}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => give(null)}>
            Cancel
          </Button>
          {canSkip ? (
            <Button variant="outline" onClick={() => give("skip")}>
              Skip
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => give("keepBoth")}>
            Keep both
          </Button>
          <Button autoFocus onClick={() => give("replace")}>
            Replace
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function FileDialogs() {
  const [request] = useRequests((state) => state.requests);
  const [count, setCount] = useState(0);
  if (request === undefined) return null;
  const close = () => {
    setCount(count + 1);
    closeFirst();
  };
  const cancel = () => {
    if ("answer" in request) request.answer(null);
    close();
  };
  return (
    <DialogWindow key={count} onWindowClosed={cancel}>
      {"answer" in request ? (
        <TakenDialog request={request} onClose={close} />
      ) : (
        <NameDialog request={request} onClose={close} />
      )}
    </DialogWindow>
  );
}
