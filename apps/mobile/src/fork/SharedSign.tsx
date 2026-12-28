import { useAtomValue } from "@effect/atom-react";
import { sharedText } from "@t3tools/client-runtime/fork/shares";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Pressable } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { forkMachines } from "./machines";
import { openShare } from "./sheets";

/** Says above the message field that links lead to the thread, and opens them. */
export function SharedSign({ thread }: { readonly thread: ScopedThreadRef | null }) {
  const links = useAtomValue(forkMachines.threadLinksAtom(thread));
  if (thread === null || links.length === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens the links"
      hitSlop={8}
      className="flex-row items-center gap-1.5 self-start px-4 pb-2 active:opacity-70"
      onPress={() => openShare(thread.environmentId, thread.threadId)}
    >
      <SymbolView name="link" size={12} tintColorClassName="accent-icon-muted" type="monochrome" />
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        {sharedText(links)}
      </Text>
      <SymbolView
        name="chevron.right"
        size={10}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

/** The same in a row of the thread list, or null. */
export function useSharedMark(
  { environmentId, id }: Pick<EnvironmentThreadShell, "environmentId" | "id">,
  tintColorClassName: string,
) {
  const links = useAtomValue(forkMachines.threadLinksAtom({ environmentId, threadId: id }));
  return links.length === 0 ? null : (
    <SymbolView name="link" size={11} tintColorClassName={tintColorClassName} type="monochrome" />
  );
}
