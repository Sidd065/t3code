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
import { tellAboutFile } from "./fileNotices";

interface TakenRequest {
  readonly question: FileQuestion;
  readonly canSkip: boolean;
  readonly answer: (answer: TakenAnswer) => void;
}

interface OpenRequest {
  readonly id: number;
  readonly request: NameRequest | TakenRequest;
}

/** A question that comes while another one is open waits for it. */
const useRequests = create<{ readonly requests: ReadonlyArray<OpenRequest> }>(() => ({
  requests: [],
}));

let lastId = 0;
const add = (request: OpenRequest["request"]) => {
  const id = ++lastId;
  useRequests.setState(({ requests }) => ({ requests: [...requests, { id, request }] }));
};
const isOpen = (id: number) => useRequests.getState().requests.some((one) => one.id === id);
const close = (id: number) =>
  useRequests.setState(({ requests }) => ({ requests: requests.filter((one) => one.id !== id) }));

export const askForName: (request: NameRequest) => void = add;

export const askTaken = (question: FileQuestion, canSkip: boolean) =>
  new Promise<TakenAnswer>((answer) => add({ question, canSkip, answer }));

function NameDialog({ id, request }: { id: number; request: NameRequest }) {
  const { title, hint, name, selected, action, submit } = request;
  const [typed, setTyped] = useState(name);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    const notice = await submit(typed);
    if (notice === null) return close(id);
    if (!isOpen(id)) return tellAboutFile(notice);
    setIsSaving(false);
    setProblem(notice.detail);
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close(id))}>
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
            <Button type="button" variant="ghost" onClick={() => close(id)}>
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

function TakenDialog({ id, request }: { id: number; request: TakenRequest }) {
  const { question, canSkip, answer } = request;
  const give = (given: TakenAnswer) => {
    answer(given);
    close(id);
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
  const [first] = useRequests((state) => state.requests);
  if (first === undefined) return null;
  const { id, request } = first;
  const cancel = () => {
    if ("answer" in request) request.answer(null);
    close(id);
  };
  return (
    <DialogWindow key={id} onWindowClosed={cancel}>
      {"answer" in request ? (
        <TakenDialog id={id} request={request} />
      ) : (
        <NameDialog id={id} request={request} />
      )}
    </DialogWindow>
  );
}
