import { ClockIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";

export const waitsForMachine = (label: string) => `Sends when “${label}” reconnects`;

/** Without T3 Code's spinner, because it can take hours. */
export const waitsForMachineBanner = (
  label: string,
): Pick<ComposerBannerStackItem, "icon" | "title"> => ({
  icon: <ClockIcon aria-hidden="true" />,
  title: <span aria-live="polite">{waitsForMachine(label)}</span>,
});

export const SENDS_ON_RECONNECT = "Sends on reconnect";

/** In the list of threads, in place of the pen for unsent text. */
export function HeldMessageSign() {
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={SENDS_ON_RECONNECT}
          className="inline-flex shrink-0 items-center"
        />
      }
      label={SENDS_ON_RECONNECT}
    >
      <ClockIcon aria-hidden className="size-3 text-warning-foreground" />
    </SharedTooltipTrigger>
  );
}
