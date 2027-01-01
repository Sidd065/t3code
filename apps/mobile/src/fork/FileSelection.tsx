import { useAtom, useAtomValue } from "@effect/atom-react";
import { type FileEntry, isIn } from "@t3tools/client-runtime/fork/files";
import * as Atom from "effect/reactivity/Atom";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../components/ui/AppText";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { fileActions, tellBusy, tellAboutFile } from "./fileActions";
import type { FilePanel } from "./FileMenu";
import { forkMachines } from "./machines";
import { canDownload, downloadFile } from "./filesOnPhone";

type Selection = { kind: "select" | "copy" | "cut"; entries: readonly FileEntry[]; busy?: boolean };
const empty: Selection = { kind: "select", entries: [] };
const selection = Atom.family((_scope: string) => Atom.make(empty).pipe(Atom.setIdleTTL(300_000)));

export const useSelection = (panel: FilePanel) =>
  useAtom(selection(JSON.stringify([panel.environmentId, panel.workspace, panel.threadId])));

function Action({ title, run }: { title: string; run: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={run}
      className="min-h-11 justify-center rounded-lg px-2 active:bg-subtle"
    >
      <Text className="font-t3-medium text-sm text-foreground">{title}</Text>
    </Pressable>
  );
}

export function FileSelectionBar({
  panel,
  change,
  add,
}: {
  panel: FilePanel;
  change: boolean;
  add: (paths: readonly string[]) => void;
}) {
  const [state, set] = useSelection(panel);
  const supportsCopy = useAtomValue(forkMachines.levelAtom(panel.environmentId)) >= 6;
  const { entries, kind } = state;
  if (!entries.length) return null;
  const clear = () => set(empty);
  const root = { ...panel, cwd: panel.workspace };
  const relative = (path: string) =>
    path.slice(panel.workspace.endsWith("/") ? panel.workspace.length : panel.workspace.length + 1);
  const own =
    change && entries.every(({ path }) => isIn(path, panel.workspace) || panel.workspace === "/");
  const local = entries.map((entry) => ({ ...entry, path: relative(entry.path) }));
  const files = entries.filter((entry) => entry.kind === "file");
  const batch = async (download: boolean) => {
    const stop = new AbortController();
    const done = tellBusy(
      download ? "Downloading files…" : kind === "cut" ? "Moving…" : "Copying…",
      () => stop.abort(),
    );
    set({ ...state, busy: true });
    const run = async () => {
      if (download) {
        for (const { path } of files) {
          if (stop.signal.aborted) break;
          await downloadFile({ ...panel, path });
        }
        clear();
      } else {
        const pending = await fileActions.paste(
          root,
          local,
          panel.cwd === panel.workspace ? "" : relative(panel.cwd),
          kind === "cut",
          stop.signal,
        );
        set(
          pending.length
            ? { kind, entries: entries.filter((_, i) => pending.includes(local[i]!)) }
            : empty,
        );
      }
    };
    await run()
      .catch((cause) => {
        set(state);
        tellAboutFile({
          title: "File operation interrupted",
          detail: String(cause),
          isError: true,
        });
      })
      .finally(done);
  };
  return (
    <View className="flex-row items-center flex-wrap bg-subtle px-2">
      <Text className="text-sm font-t3-bold text-foreground px-2">
        {entries.length} {kind === "select" ? "selected" : kind === "cut" ? "to move" : "to copy"}
      </Text>
      {!state.busy ? (
        <>
          <Action title="Cancel" run={clear} />
          {kind === "select" ? (
            <>
              {own ? (
                <>
                  {supportsCopy ? (
                    <Action title="Copy" run={() => set({ kind: "copy", entries })} />
                  ) : null}
                  <Action title="Cut" run={() => set({ kind: "cut", entries })} />
                  <Action
                    title="Delete"
                    run={() =>
                      void fileActions.remove(root, local).then((gone) => {
                        if (gone.length) clear();
                      })
                    }
                  />
                </>
              ) : null}
              <Action
                title="Copy paths"
                run={() => void copyTextWithHaptic(entries.map((e) => e.path).join("\n"))}
              />
              {panel.threadId !== null ? (
                <Action
                  title="Add to chat"
                  run={() => {
                    add(entries.map((e) => e.path));
                    clear();
                  }}
                />
              ) : null}
              {canDownload && files.length > 0 ? (
                <Action
                  title={"Download " + files.length + " file(s)"}
                  run={() => void batch(true)}
                />
              ) : null}
            </>
          ) : own ? (
            <Action title="Paste here" run={() => void batch(false)} />
          ) : (
            <Text className="text-sm text-foreground">Return to project to paste</Text>
          )}
        </>
      ) : null}
    </View>
  );
}
