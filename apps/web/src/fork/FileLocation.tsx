import { useAtom, useAtomValue } from "@effect/atom-react";
import { fileLocation, folderHistory, folderPath } from "@t3tools/client-runtime/fork/fileLocation";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FolderRootIcon,
  HouseIcon,
  LockKeyholeIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { serverEnvironment } from "~/state/server";

export const enterFolderItem = { id: "enter-folder", label: "Open folder here" };

export function useFileLocation(
  { environmentId, threadId }: ScopedThreadRef,
  cwd: string,
  linkedFolder: string | null,
  clearSelection: () => void,
) {
  const home = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.homeDirectory,
  );
  const workspace = folderPath(cwd, home);
  const scope = JSON.stringify(["web", environmentId, threadId, cwd, linkedFolder]);
  const [history, setHistory] = useAtom(folderHistory(scope));
  const initial = linkedFolder === null ? workspace : folderPath(linkedFolder, home);
  if (!workspace || !initial) return undefined;

  const location = fileLocation(initial, workspace, history);
  const prefix = workspace === "/" ? "/" : workspace + "/";
  const outside = location.path !== workspace && !location.path.startsWith(prefix);
  const base = outside ? "" : location.path.slice(prefix.length);
  function visit(next: string) {
    if (next === location.path) return;
    clearSelection();
    setHistory(location.visit(next));
  }
  return {
    ...location,
    scope,
    workspace,
    outside,
    base,
    home: home ? folderPath(home) : null,
    visit,
    goBack() {
      if (!location.back) return;
      clearSelection();
      setHistory(location.back);
    },
    panelPath: (path: string) => projectPanelPath(location.file(path)),
    selected: (path: string | null) => (path ? location.selection(projectEntryPath(path)) : null),
  };
}

export type FileNavigation = NonNullable<ReturnType<typeof useFileLocation>>;

function Action({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: (() => void) | undefined;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          disabled={!onClick}
          onClick={onClick}
        />
      }
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

// The browser remounts on folder changes. Typing a path alone never changes the tree.
function revealLast(node: HTMLElement | null) {
  if (node) node.scrollLeft = node.scrollWidth;
}

export function FileLocationBar({ nav }: { nav: FileNavigation }) {
  const [draft, setDraft] = useState(nav.path);
  const [invalid, setInvalid] = useState(false);
  const target = (path: string | null | undefined) =>
    path && path !== nav.path ? () => nav.visit(path) : undefined;
  const go = () => {
    const path = folderPath(draft, nav.home ?? undefined);
    setInvalid(!path);
    if (!path) return;
    setDraft(path);
    nav.visit(path);
  };
  return (
    <div
      className="flex min-w-0 shrink-0 flex-col gap-0.5 border-b border-border/60 px-2 py-1"
      dir="ltr"
    >
      <div className="flex min-w-0 items-center">
        <Action label="Back to previous folder" onClick={nav.back ? nav.goBack : undefined}>
          <ArrowLeftIcon />
        </Action>
        <Action label="Parent folder" onClick={target(nav.parent)}>
          <ArrowUpIcon />
        </Action>
        <Action label="Home folder" onClick={target(nav.home)}>
          <HouseIcon />
        </Action>
        <Action label="Project folder" onClick={target(nav.workspace)}>
          <FolderRootIcon />
        </Action>
        {nav.outside ? (
          <span
            className="ml-auto flex min-w-0 items-center gap-1 text-2xs text-muted-foreground"
            aria-label="Outside the project. Read only."
          >
            <LockKeyholeIcon className="size-3 shrink-0" />
            <span className="truncate">Read only</span>
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <InputGroup className="h-7 min-w-0 flex-1">
          <InputGroupInput
            dir="ltr"
            size="sm"
            aria-label="Folder location"
            spellCheck={false}
            autoComplete="off"
            value={draft}
            aria-invalid={invalid}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key !== "Enter" && event.key !== "Escape") return;
              event.stopPropagation();
              event.preventDefault();
              if (event.key === "Enter") go();
              else {
                setDraft(nav.path);
                setInvalid(false);
                event.currentTarget.blur();
              }
            }}
          />
        </InputGroup>
        <Action label="Go to folder" onClick={go}>
          <ArrowRightIcon />
        </Action>
      </div>
      {invalid ? (
        <p role="alert" className="text-2xs text-destructive">
          Enter an absolute folder path or ~/folder.
        </p>
      ) : null}
      <nav
        aria-label="Folder breadcrumbs"
        className="flex min-w-0 items-center overflow-x-auto [scrollbar-width:none]"
        ref={revealLast}
      >
        {nav.crumbs.map(({ path, name }, index) => (
          <span key={path} className="flex shrink-0 items-center">
            {index > 0 ? <ChevronRightIcon className="size-3 text-muted-foreground" /> : null}
            <SharedTooltipTrigger
              label={path}
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="max-w-36"
                  aria-current={path === nav.path ? "location" : undefined}
                  onClick={() => nav.visit(path)}
                />
              }
            >
              <span className="truncate">{name}</span>
            </SharedTooltipTrigger>
          </span>
        ))}
      </nav>
    </div>
  );
}
