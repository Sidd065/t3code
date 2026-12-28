import { useAtomValue } from "@effect/atom-react";
import { sharedText } from "@t3tools/client-runtime/fork/shares";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { LinkIcon } from "lucide-react";

import { openGuestShareDialog } from "../components/chat/guestShareDialogState";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { forkMachines } from "./state";

/** Says above a thread that links lead to it, and opens them. */
export function SharedSign({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const links = useAtomValue(forkMachines.threadLinksAtom(threadRef));
  if (links.length === 0) return null;
  const text = sharedText(links);
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      aria-label={text}
      onClick={() => openGuestShareDialog(threadRef)}
    >
      <LinkIcon />
      <span className="max-md:hidden">{text}</span>
    </Button>
  );
}

/** The same in the list of threads. */
export function SharedMark({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const links = useAtomValue(forkMachines.threadLinksAtom(threadRef));
  if (links.length === 0) return null;
  const text = sharedText(links);
  return (
    <SharedTooltipTrigger
      render={<span role="img" aria-label={text} className="inline-flex shrink-0 items-center" />}
      label={text}
    >
      <LinkIcon aria-hidden className="size-3 text-muted-foreground/65" />
    </SharedTooltipTrigger>
  );
}
