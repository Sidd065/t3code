import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { nextStep } from "@t3tools/client-runtime/fork/notes";
import { unsentLine } from "@t3tools/client-runtime/fork/texts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { POP_DIRECTIONAL_ISOLATE, textDirectionIsolate } from "@t3tools/shared/textDirection";

import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";
import { composerDraftsAtom, type ComposerDraft } from "../state/use-composer-drafts";
import { forkTexts } from "./texts";

interface RowLook {
  /** The thread that is open next to the list. */
  readonly selected: boolean;
  readonly sidebar: boolean;
}

function unsentOf(draft: ComposerDraft | undefined): string | null {
  if (draft === undefined) return null;
  const line = unsentLine(draft.text);
  if (line !== "") return line;
  const { length } = draft.attachments;
  return length === 0 ? null : length === 1 ? "1 attachment" : `${length} attachments`;
}

function RowText({
  label,
  text,
  labelClassName,
  look: { selected, sidebar },
}: {
  readonly label: string;
  readonly text: string;
  readonly labelClassName: string;
  readonly look: RowLook;
}) {
  return (
    <Text
      className={cn(
        "text-xs",
        selected
          ? "text-thread-selected-foreground-muted"
          : sidebar
            ? "text-drawer-foreground-muted"
            : "text-foreground-muted",
      )}
      numberOfLines={1}
    >
      <Text className={cn("text-xs font-t3-medium", labelClassName)}>{label}</Text>{" "}
      {textDirectionIsolate(text) + text + POP_DIRECTIONAL_ISOLATE}
    </Text>
  );
}

/** What waits in a thread, below its title in the list: its unsent message and the next step of its note. */
export function useThreadRowTexts(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
  look: RowLook,
) {
  const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const draft = useAtomValue(composerDraftsAtom, (drafts) => unsentOf(drafts[key]));
  const step = nextStep(useAtomValue(forkTexts.noteAtom(key)))?.text;
  // An open thread has its message in front of the owner already.
  const unsent = look.selected ? null : draft;
  if (unsent === null && step === undefined) return null;
  return (
    <>
      {unsent === null ? null : (
        <RowText
          label="Draft:"
          labelClassName="text-adaptive-amber-700-300"
          text={unsent}
          look={look}
        />
      )}
      {step === undefined ? null : (
        <RowText
          label="Note:"
          labelClassName={
            look.selected
              ? "text-thread-selected-foreground"
              : look.sidebar
                ? "text-drawer-foreground-muted"
                : "text-foreground-secondary"
          }
          text={step}
          look={look}
        />
      )}
    </>
  );
}
