import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import { accountBadge, type AccountBadge } from "@t3tools/client-runtime/fork/accountViews";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ProviderStatusDot } from "../features/settings/components/ProviderStatusDot";
import { useBarColor, WindowRow } from "../features/usage/UsageLimitsSection";
import { useUpcomingTime } from "./words";

const DOTS = { good: "success", warning: "warning", bad: "danger", quiet: "muted" } as const;

const TEXTS: Readonly<Record<AccountBadge["tone"], string>> = {
  good: "shrink text-foreground",
  warning: "shrink text-warning-foreground",
  bad: "shrink text-danger-foreground",
  quiet: "shrink text-foreground-muted",
};

/** Whether the account is used now, used up or signed out. */
export function AccountState({
  row,
  isFirst,
}: {
  readonly row: ForkAccountRow;
  /** New threads start on it. */
  readonly isFirst: boolean;
}) {
  const badge = accountBadge(row, isFirst, useUpcomingTime());
  if (badge === null) return null;
  return (
    <View className="flex-row items-center gap-1.5">
      <ProviderStatusDot tone={DOTS[badge.tone]} />
      <Text textRole="footnote" className={TEXTS[badge.tone]}>
        {badge.text}
      </Text>
    </View>
  );
}

/** What is left of each limit of the account, as the Usage page draws it. */
export function AccountBars({ row, now }: { readonly row: ForkAccountRow; readonly now: number }) {
  const ownColor = normalizeProviderAccentColor(row.newest.instance.explicitInstance?.accentColor);
  const providerColor = useBarColor(row.driver);
  const windows = row.newest.provider?.usageLimits?.windows ?? [];
  if (windows.length === 0) return null;
  return (
    <View className="gap-3">
      {windows.map((window) => (
        <WindowRow key={window.id} window={window} color={ownColor ?? providerColor} now={now} />
      ))}
    </View>
  );
}

export function AccountNotes({ notes }: { readonly notes: ReadonlyArray<string> }) {
  return notes.map((note) => (
    <Text key={note} textRole="footnote" className="text-warning-foreground">
      {note}
    </Text>
  ));
}
