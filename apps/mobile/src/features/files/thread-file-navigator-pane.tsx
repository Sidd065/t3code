import { useFileLocation } from "../../fork/FileLocation";
import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { environmentSession } from "../../state/session";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AppBar } from "../../components/ui/AppBar";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useGT, useMessages } from "gt-react-native";

import { SheetPane } from "../../components/ui/SheetPane";

import { SheetFileNotices } from "../../fork/FileNotices";
import { useFileChanges } from "../../fork/useFileChanges";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentConnection } from "../../state/presentation";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { FileTreeBrowser } from "./FileTreeBrowser";
import { useFileTreeEntries } from "./useFileTreeEntries";
import { preloadWorkspaceFileContents } from "./preload-workspace-file";

export function ThreadFileNavigatorPane(props: {
  readonly cwd: string;
  /** The folder in which the thread works, if `cwd` is another one. */
  readonly workspace?: string;
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId | null;
  readonly projectName: string;
  readonly selectedPath: string | null;
  readonly onSelectFile: (path: string) => void;
}) {
  const gt = useGT();
  const { themeAppearance: highlightTheme } = useAppearancePreferences();
  const messages = useMessages();
  const fileAccessSession = useEnvironmentQuery(
    environmentSession.sessionStateAtom(props.environmentId),
  );
  const fileEnvironment = useEnvironmentConnection(props.environmentId);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.connection,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    messages,
  );
  const { canReadFiles } = fileAccess;
  const browser = useFileLocation(
    props.environmentId,
    props.threadId ?? null,
    props.workspace ?? props.cwd,
    canReadFiles ? props.cwd : null,
    true,
  );
  const { key: workspaceKey, searchQuery, setSearchQuery } = browser;
  const entriesQuery = useFileTreeEntries({
    environmentId: props.environmentId,
    cwd: browser.cwd,
    searchQuery,
  });
  const fileChanges = useFileChanges(
    {
      environmentId: props.environmentId,
      threadId: props.threadId ?? null,
      workspace: props.workspace ?? props.cwd,
      projectName: props.projectName,
      cwd: browser.cwd,
    },
    entriesQuery,
  );
  const handlePreviewFile = (relativePath: string) => {
    preloadWorkspaceFileContents({
      cwd: browser.enter ? (props.workspace ?? props.cwd) : props.cwd,
      environmentId: props.environmentId,
      relativePath: projectPanelPath(browser.file(relativePath)),
      theme: highlightTheme,
    });
  };
  const fileTree = (
    <FileTreeBrowser
      key={workspaceKey}
      onEnter={browser.enter}
      revealSelection={entriesQuery.revealSelection}
      expandedPaths={entriesQuery.expandedPaths}
      setExpandedPaths={entriesQuery.setExpandedPaths}
      entries={entriesQuery.entries}
      loadingDirectories={entriesQuery.loadingDirectories}
      onLoadDirectory={entriesQuery.loadDirectory}
      error={
        canReadFiles
          ? entriesQuery.error
          : fileAccess.isPending
            ? null
            : (fileAccess.error ?? gt`This connection cannot read host files.`)
      }
      isPending={fileAccess.isPending || entriesQuery.isPending}
      isRefreshing={entriesQuery.isRefreshing}
      searchQuery={searchQuery}
      searchResultPaths={entriesQuery.searchResultPaths}
      searchTruncated={entriesQuery.searchTruncated}
      selectedPath={browser.selection(props.selectedPath) ?? entriesQuery.selectedPath}
      onPreviewFile={handlePreviewFile}
      onRefresh={entriesQuery.refresh}
      onSelectFile={(path) => {
        entriesQuery.selectPath(path);
        props.onSelectFile(browser.file(path));
      }}
      panel={fileChanges.panel}
    />
  );

  return (
    <SheetPane>
      <AppBar
        title={gt({ context: "screen title, workspace files" })`Files`}
        subtitle={props.projectName}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt`Search files`,
        }}
        refresh={{ accessibilityLabel: gt`Refresh files`, onPress: entriesQuery.refresh }}
        menus={fileChanges.menus}
      />
      <ScreenContent insetHorizontal avoidsKeyboard>
        {browser.bar}
        {fileTree}
        <SheetFileNotices />
      </ScreenContent>
    </SheetPane>
  );
}
