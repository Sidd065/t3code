import { useFocusEffect, usePreventRemove } from "@react-navigation/native";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectWriteFileError, type ProjectReadFileResult } from "@t3tools/contracts/project";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { Alert, BackHandler, Platform, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppText, AppTextInput } from "../components/ui/AppText";
import { KeyboardPaddedBody } from "../components/ui/KeyboardPaddedBody";
import { Button } from "../components/ui/Button";
import { isAbsolutePath } from "../features/files/filePath";
import { appAtomRegistry } from "../state/atom-registry";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

const isWriteError = Schema.is(ProjectWriteFileError);
function editable(data: ProjectReadFileResult | null) {
  return (
    data &&
    !data.truncated &&
    !data.readOnly &&
    data.exists !== false &&
    !data.contents.includes("\0")
  );
}
interface Target {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  contents: string;
}
export function useFileEditor(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  relativePath: string | null,
  data: ProjectReadFileResult | null,
) {
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const [target, setTarget] = useState<Target | null>(null);
  const items =
    Platform.OS === "android" &&
    writable &&
    environmentId &&
    cwd &&
    relativePath &&
    !isAbsolutePath(relativePath) &&
    !/^~[\\/]/.test(relativePath) &&
    !relativePath.split(/[\\/]/).includes("..") &&
    editable(data) &&
    data
      ? [
          {
            id: "edit-file",
            title: "Edit file",
            icon: "pencil",
            inline: false,
            onPress: () => setTarget({ environmentId, cwd, relativePath, contents: data.contents }),
          },
        ]
      : [];
  return {
    items,
    dialog: target ? <Editor target={target} close={() => setTarget(null)} /> : null,
  };
}
function Editor({ target, close }: { target: Target; close: () => void }) {
  const { environmentId, cwd, relativePath } = target;
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const write = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const [base, setBase] = useState(target.contents);
  const [text, setText] = useState(target.contents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = projectEnvironment.readFile({ environmentId, input: { cwd, relativePath } });
  const cancel = () => {
    if (busy) return;
    if (text === base) return close();
    Alert.alert("Discard unsaved changes?", relativePath, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: close },
    ]);
  };
  usePreventRemove(busy || text !== base, cancel);
  useFocusEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      cancel();
      return true;
    });
    return () => subscription.remove();
  });
  const reload = async () => {
    setBusy(true);
    appAtomRegistry.refresh(query);
    const result = await executeAtomQuery(appAtomRegistry, query, { reportFailure: false });
    setBusy(false);
    if (result._tag !== "Success" || !editable(result.value))
      return setError("Cannot reload this file. Your edits are still here.");
    setBase(result.value.contents);
    setText(result.value.contents);
    setError("");
  };
  const save = async (overwrite = false) => {
    if (busy || !writable) return;
    setBusy(true);
    const result = await write({
      environmentId,
      input: {
        cwd,
        relativePath,
        contents: text,
        ...(overwrite ? {} : { ifRevisions: [fileContentRevision(base)] }),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      appAtomRegistry.refresh(query);
      close();
      return;
    }
    const failure = squashAtomCommandFailure(result);
    if (isWriteError(failure) && failure.failure === "changed_on_disk") {
      Alert.alert(
        "File changed on disk",
        "Reload discards your edits. Overwrite replaces the current file with your text.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Reload", onPress: () => void reload() },
          { text: "Overwrite", style: "destructive", onPress: () => void save(true) },
        ],
      );
    } else
      setError(
        failure instanceof Error ? failure.message : "Save failed. Your edits are still here.",
      );
  };
  return (
    <SafeAreaView style={{ flex: 1 }}>
      <View className="flex-1 bg-sheet">
        <View className="flex-row items-center gap-2 p-2">
          <Button label="Cancel" tone="secondary" onPress={cancel} disabled={busy} />
          <AppText className="flex-1 text-foreground" numberOfLines={1} ellipsizeMode="head">
            {relativePath}
          </AppText>
          <Button
            label={busy ? "Working…" : "Save"}
            disabled={!writable || busy || text === base}
            onPress={() => void save()}
          />
        </View>
        {error || !writable ? (
          <AppText accessibilityRole="alert" className="p-3 text-foreground">
            {error || "Write access unavailable"}
          </AppText>
        ) : null}
        <KeyboardPaddedBody>
          <AppTextInput
            accessibilityLabel="File contents"
            multiline
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            textAlignVertical="top"
            editable={!busy}
            value={text}
            onChangeText={setText}
            className="flex-1 min-h-0 rounded-none border-0 font-mono text-sm"
            disableFullscreenUI
          />
        </KeyboardPaddedBody>
      </View>
    </SafeAreaView>
  );
}
