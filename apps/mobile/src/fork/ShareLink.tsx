import { revokeQuestion, shareTerms, shareVisitors } from "@t3tools/client-runtime/fork/shares";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkShare } from "@t3tools/contracts/fork/shares";
import { useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Platform, Share, View } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListSection } from "../components/ui/ListSection";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { useDeadlinePassed, useNowMinuteMs } from "../lib/clock";
import { tryCopyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { useAtomCommand } from "../state/use-atom-command";
import { Hint } from "./Hint";
import { forkMachines } from "./machines";
import { useWriteToMachine } from "./state";

const COPIED_SHOWS_MS = 2_000;

/** What a link allows and for how long, and who has it open. */
export function useShareLines() {
  const m = useMessages();
  const now = useNowMinuteMs();
  return (link: ForkShare) => [
    shareTerms(link, now),
    shareVisitors(link, (iso) => formatRelativeTimeLabel(iso, m, now)),
  ];
}

/** One link, with all that can be done with it. */
export function ShareLink({
  environmentId,
  link,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: ForkShare;
  /** More rows beside those for the address. */
  readonly children?: ReactNode;
}) {
  const lines = useShareLines();
  const revoke = useAtomCommand(forkMachines.revokeShares, { reportFailure: false });
  const writeTo = useWriteToMachine(environmentId);
  const [isRevoking, setIsRevoking] = useState(false);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const isOver = useDeadlinePassed(copiedAt === null ? null : copiedAt + COPIED_SHOWS_MS);
  const isCopied = copiedAt !== null && !isOver;
  const { id, url, guests } = link;

  const copy = async (address: string) => {
    if (await tryCopyTextWithHaptic(address, { target: "share link" })) setCopiedAt(Date.now());
    else Dialog.alert("The link was not copied", "Try again.");
  };
  const send = (address: string) => {
    // Android sends only the message, and iOS makes a preview only from the address.
    Share.share(Platform.OS === "ios" ? { url: address } : { message: address }).catch(() =>
      Dialog.alert("The link was not sent", "Copy it instead."),
    );
  };
  const end = async () => {
    setIsRevoking(true);
    await writeTo(() => revoke({ environmentId, input: { ids: [id] } }));
    setIsRevoking(false);
  };
  const askToEnd = () => {
    if (guests.length === 0) return void end();
    Dialog.confirm({
      ...revokeQuestion(link),
      confirmText: "Revoke",
      destructive: true,
      onConfirm: () => void end(),
    });
  };

  return (
    <SheetFormScrollView>
      <View className="gap-1">
        {lines(link).map((line) => (
          <Hint key={line}>{line}</Hint>
        ))}
      </View>
      <ListSection separated>
        <ListActionRow
          icon="square.and.arrow.up"
          label="Send…"
          disabled={url === null}
          onPress={() => (url === null ? undefined : send(url))}
        />
        <ListActionRow
          icon={isCopied ? "checkmark" : "doc.on.doc"}
          label={isCopied ? "Copied" : "Copy"}
          disabled={url === null}
          onPress={() => (url === null ? undefined : void copy(url))}
        />
        {children}
      </ListSection>
      <ListSection>
        <ListActionRow
          icon="xmark.circle"
          tone="danger"
          label={guests.length === 0 ? "Revoke" : "Revoke…"}
          loading={isRevoking}
          onPress={askToEnd}
        />
      </ListSection>
    </SheetFormScrollView>
  );
}
