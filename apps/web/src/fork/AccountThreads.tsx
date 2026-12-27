import { useAtomValue } from "@effect/atom-react";
import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import type { ForkWait } from "@t3tools/contracts/fork/waits";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { textDirection } from "../textDirection";
import { buildThreadRouteParams } from "../threadRoutes";
import { openMoveThreadsDialog } from "./moveThreadsRequest";
import { forkMachines } from "./state";
import { useUpcomingTime } from "./words";

const SHOWN_AT_FIRST = 8;

function stateOf(
  thread: EnvironmentThreadShell,
  wait: ForkWait | undefined,
  time: (iso: string) => string,
): string {
  if (wait?.reason === "move") return "Moves when its turn ends";
  if (wait !== undefined) {
    return wait.goesOnAt === null ? "Waits for you" : `Goes on at ${time(wait.goesOnAt)}`;
  }
  if (threadRuntimeIsActive(thread.runtime)) return "Working";
  return thread.settledOverride === "settled" ? "Settled" : "";
}

function ThreadLine({
  thread,
  isPicked,
  onPick,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly isPicked: boolean;
  readonly onPick: (isPicked: boolean) => void;
}) {
  const time = useUpcomingTime();
  const waits = useAtomValue(forkMachines.waitsAtom(thread.environmentId));
  const wait = waits.find(({ threadId }) => threadId === thread.id);
  return (
    <li className="flex min-h-8 items-center gap-2.5">
      <Checkbox
        checked={isPicked}
        onCheckedChange={(checked) => onPick(checked === true)}
        aria-label={`Select ${thread.title}`}
      />
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
        dir={textDirection(thread.title)}
        className="min-w-0 flex-1 truncate text-sm text-foreground hover:underline"
      >
        {thread.title}
      </Link>
      <span className="shrink-0 text-xs text-muted-foreground">{stateOf(thread, wait, time)}</span>
    </li>
  );
}

/** The threads of an account, to open one of them or to move some or all. */
export function AccountThreads({
  row,
  threads,
}: {
  readonly row: ForkAccountRow;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [showsAll, setShowsAll] = useState(false);
  const chosen = threads.filter(({ id }) => picked.has(id));
  const shown = showsAll ? threads : threads.slice(0, SHOWN_AT_FIRST);
  return (
    <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-2">
      <ul className="flex flex-col">
        {shown.map((thread) => (
          <ThreadLine
            key={`${thread.environmentId}:${thread.id}`}
            thread={thread}
            isPicked={picked.has(thread.id)}
            onPick={(isPicked) =>
              setPicked((before) => {
                const next = new Set(before);
                if (isPicked) next.add(thread.id);
                else next.delete(thread.id);
                return next;
              })
            }
          />
        ))}
      </ul>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
        <Button
          size="xs"
          variant="outline"
          disabled={chosen.length === 0}
          onClick={() => openMoveThreadsDialog({ type: "threads", threads: chosen })}
        >
          {chosen.length === 0 ? "Move selected…" : `Move ${chosen.length} selected…`}
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => openMoveThreadsDialog({ type: "account", row })}
        >
          Move all…
        </Button>
        {threads.length > shown.length ? (
          <Button size="xs" variant="ghost-muted" onClick={() => setShowsAll(true)}>
            {`Show ${threads.length - shown.length} more`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
