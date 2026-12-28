import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sharedLinks } from "@t3tools/client-runtime/fork/shares";
import { Link } from "@tanstack/react-router";

import { SettingsSection } from "../components/settings/settingsLayout";
import { textDirection } from "../textDirection";
import { buildThreadRouteParams } from "../threadRoutes";
import { ShareLinkRow } from "./ShareLinkRow";
import { SHARED_LINKS } from "./settingsSearch";
import { forkMachines } from "./state";

const ROW = "px-3 py-3 sm:px-4";

/** The links of all machines, or of one. */
export function SharedLinks({ machineId }: { readonly machineId: string | null }) {
  const all = useAtomValue(forkMachines.sharingMachinesAtom);
  const machines = all.filter(
    ({ environmentId }) => machineId === null || environmentId === machineId,
  );
  if (machines.length === 0) return null;
  const links = sharedLinks(machines);
  const unknown = machines.filter(({ shares }) => shares === null);
  return (
    <SettingsSection
      id={SHARED_LINKS.id}
      title={SHARED_LINKS.title}
      description="Threads that people without the app can open."
    >
      {links.map(({ machine, link }) => (
        <div key={link.id} data-slot="settings-row" className={ROW}>
          <ShareLinkRow
            environmentId={machine.environmentId}
            link={link}
            heading={<ThreadOf machine={machine} link={link} showsMachine={all.length > 1} />}
          />
        </div>
      ))}
      {links.length === 0 && unknown.length < machines.length ? (
        <p className={`${ROW} text-sm text-muted-foreground`}>
          No thread is shared. You share one from its menu.
        </p>
      ) : null}
      {unknown.map(({ environmentId, label }) => (
        <p key={environmentId} className={`${ROW} text-sm text-muted-foreground`}>
          {`${label} is not connected, so its links are not known.`}
        </p>
      ))}
    </SettingsSection>
  );
}

function ThreadOf({
  machine,
  link,
  showsMachine,
}: ReturnType<typeof sharedLinks>[number] & { readonly showsMachine: boolean }) {
  const { threadId, threadTitle } = link;
  return (
    <p className="flex min-w-0 gap-1">
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(machine.environmentId, threadId))}
        dir={textDirection(threadTitle)}
        className="truncate hover:underline"
      >
        {threadTitle}
      </Link>
      {showsMachine ? <span className="shrink-0">{`· ${machine.label}`}</span> : null}
    </p>
  );
}
