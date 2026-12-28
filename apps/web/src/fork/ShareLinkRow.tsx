import { shareName, shareTerms, shareVisitors } from "@t3tools/client-runtime/fork/shares";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkShare } from "@t3tools/contracts/fork/shares";
import { useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { requestConfirmDialog } from "../confirmDialog";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useAtomCommand } from "../state/use-atom-command";
import { forkMachines, useWriteToMachine } from "./state";
import { useNowMinuteMs } from "./useNowMinuteMs";

/** Copies the address of a link, and says when that did not work. */
export const useCopyShareLink = () =>
  useCopyToClipboard({
    onError: () =>
      toastManager.add({
        type: "error",
        title: "The link was not copied",
        description: "The browser did not allow it. Copy it from the list of links.",
      }),
  });

export function ShareLinkRow({
  environmentId,
  link,
  heading,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: ForkShare;
  /** What the link leads to, where the page does not say. */
  readonly heading?: ReactNode;
}) {
  const m = useMessages();
  const now = useNowMinuteMs();
  const { copyToClipboard, isCopied } = useCopyShareLink();
  const revoke = useAtomCommand(forkMachines.revokeShares, { reportFailure: false });
  const writeTo = useWriteToMachine(environmentId);
  const [isRevoking, setIsRevoking] = useState(false);
  const { id, url, guests } = link;
  const name = shareName(link);

  const end = async () => {
    const isSure =
      guests.length === 0 ||
      (await requestConfirmDialog(
        `Revoke "${name}"?\nNobody can open the thread with it any more. Open pages close at once.`,
        { variant: "destructive" },
      ));
    if (isSure !== true) return;
    setIsRevoking(true);
    await writeTo(() => revoke({ environmentId, input: { ids: [id] } }));
    setIsRevoking(false);
  };

  return (
    <div className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-muted-foreground">
        {heading}
        <p dir="auto" className="truncate text-sm font-medium text-foreground">
          {name}
        </p>
        <p>{shareTerms(link, now)}</p>
        <p dir="auto" className="line-clamp-2">
          {shareVisitors(link, (iso) => formatRelativeTimeLabel(iso, m, now))}
        </p>
      </div>
      <Button
        size="xs"
        variant="outline"
        disabled={url === null}
        aria-label={`Copy ${name}`}
        onClick={() => (url === null ? undefined : copyToClipboard(url))}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
        {isCopied ? "Copied" : "Copy"}
      </Button>
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={isRevoking}
        aria-label={`Revoke ${name}`}
        onClick={() => void end()}
      >
        Revoke
      </Button>
    </div>
  );
}
