import { useAtomValue } from "@effect/atom-react";
import { SHARED_LINKS_LIST, sharedLinks, shareName } from "@t3tools/client-runtime/fork/shares";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { ListRow } from "../components/ui/ListRow";
import { AppText as Text } from "../components/ui/AppText";
import { ListSection } from "../components/ui/ListSection";
import { Sheet } from "../components/ui/Sheet";
import { useOpenThread } from "../features/threads/thread-inspector-navigation";
import { forkMachines } from "./machines";
import { ShareLink, useShareLines } from "./ShareLink";

type SharedLink = ReturnType<typeof sharedLinks>[number];

function SharedLinkSheet({
  shared: { machine, link },
  hasEnded,
  onClose,
}: {
  readonly shared: SharedLink;
  readonly hasEnded: boolean;
  readonly onClose: () => void;
}) {
  const openThread = useOpenThread();
  const [opensThread, setOpensThread] = useState(false);
  const { environmentId } = machine;
  return (
    <Sheet
      title={shareName(link)}
      open={!hasEnded && !opensThread}
      onClose={() => {
        onClose();
        if (opensThread) openThread({ environmentId, threadId: link.threadId });
      }}
      fullHeight
    >
      <ShareLink environmentId={environmentId} link={link}>
        <ListRow
          icon="text.bubble"
          label="Open thread"
          description={link.threadTitle}
          onPress={() => setOpensThread(true)}
        />
      </ShareLink>
    </Sheet>
  );
}

/** The links of the given machines, in the settings. */
export function SharedLinks({ machineIds }: { readonly machineIds: ReadonlyArray<EnvironmentId> }) {
  const all = useAtomValue(forkMachines.sharingMachinesAtom);
  const lines = useShareLines();
  const [opened, setOpened] = useState<SharedLink | null>(null);
  const machines = all.filter(({ environmentId }) => machineIds.includes(environmentId));
  if (machines.length === 0) return null;
  const links = sharedLinks(machines);
  const unknown = machines.filter(({ shares }) => shares === null);
  const current = links.find(({ link }) => link.id === opened?.link.id);
  const notes = [
    ...(links.length === 0 && unknown.length < machines.length ? [SHARED_LINKS_LIST.empty] : []),
    ...unknown.map(({ label }) => SHARED_LINKS_LIST.unknown(label)),
  ];
  return (
    <>
      <ListSection title={SHARED_LINKS_LIST.title} footer={SHARED_LINKS_LIST.detail} separated>
        {links.map((shared) => (
          <ListRow
            key={shared.link.id}
            label={shared.link.threadTitle}
            description={[
              all.length > 1
                ? `${shareName(shared.link)} · ${shared.machine.label}`
                : shareName(shared.link),
              ...lines(shared.link),
            ].join("\n")}
            onPress={() => setOpened(shared)}
          />
        ))}
        {notes.map((note) => (
          <Text key={note} textRole="body" className="px-4 py-3 text-foreground-muted">
            {note}
          </Text>
        ))}
      </ListSection>
      {opened === null ? null : (
        <SharedLinkSheet
          key={opened.link.id}
          shared={current ?? opened}
          hasEnded={current === undefined}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
