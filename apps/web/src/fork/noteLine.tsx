import { useAtomValue } from "@effect/atom-react";
import { nextStep } from "@t3tools/client-runtime/fork/notes";
import { StickyNoteIcon } from "lucide-react";
import type { ReactNode } from "react";

import { forkTexts } from "./texts";

const NO_LINE = { heightRem: 0, element: null };

/** The next step from a thread's note, as one more line of its row in the sidebar. */
export function useNoteLine(threadKey: string): {
  readonly heightRem: number;
  readonly element: ReactNode;
} {
  const text = nextStep(useAtomValue(forkTexts.noteAtom(threadKey)))?.text;
  if (text === undefined) return NO_LINE;
  return {
    heightRem: 1.125,
    element: (
      <div className="mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-xs text-secondary-label">
        <StickyNoteIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <span dir="auto" className="min-w-0 truncate">
          {text}
        </span>
      </div>
    ),
  };
}
