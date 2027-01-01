import { useAtom, useAtomValue } from "@effect/atom-react";
import { useFocusEffect, useRoute } from "@react-navigation/native";
import { fileLocation, folderHistory, folderPath } from "@t3tools/client-runtime/fork/fileLocation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import {
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  View,
} from "react-native";

import { AppText as Text, AppTextInput, PLAIN_INPUT_CLASS_NAME } from "../components/ui/AppText";
import { serverEnvironment } from "../state/server";

export function useFileLocation(
  environmentId: EnvironmentId | null,
  threadId: string | null,
  workspace: string | null,
  initial: string | null,
  inspector = false,
) {
  const route = useRoute();
  const fileRoute = route.name === "ThreadFile" || route.name === "NewTaskFile";
  // A phone unmounts the sheet during preview. Keep its folder history alive even for long reads.
  const keepSheet = Platform.OS === "android" && fileRoute && initial === null;
  const scope = JSON.stringify([
    environmentId,
    threadId,
    workspace,
    keepSheet ? workspace : initial,
    inspector || keepSheet ? "pane" : route.key,
  ]);
  const [history, setHistory] = useAtom(folderHistory(scope));
  const enabled =
    Platform.OS === "android" &&
    initial?.startsWith("/") &&
    workspace !== null &&
    environmentId !== null;
  const location = fileLocation(initial ?? "", workspace ?? "", enabled ? history : []);
  const cwd = enabled ? location.path : initial;
  const key = JSON.stringify([scope, cwd]);
  const [search, setSearch] = useState({ key, text: "" });
  const searchQuery = search.key === key ? search.text : "";
  const setSearchQuery = (text: string) => setSearch({ key, text });
  const visit = (path: string) => {
    Keyboard.dismiss();
    setSearchQuery("");
    setHistory(location.visit(path));
  };
  const back = () => {
    if (searchQuery) setSearchQuery("");
    else if (location.back) setHistory(location.back);
    else return false;
    Keyboard.dismiss();
    return true;
  };
  return {
    cwd,
    key,
    searchQuery,
    setSearchQuery,
    selection: enabled ? location.selection : (name: string | null) => name,
    file: enabled ? location.file : (name: string) => name,
    enter: enabled ? (name: string) => visit(location.child(name)) : undefined,
    back: () => Boolean(enabled && back()),
    bar: enabled ? (
      <LocationBar
        key={key}
        handlesHardwareBack={!inspector || !fileRoute}
        environmentId={environmentId}
        workspace={workspace}
        location={location}
        visit={visit}
        back={back}
      />
    ) : null,
  };
}

function LocationBar({
  handlesHardwareBack,
  environmentId,
  workspace,
  location,
  visit,
  back,
}: {
  handlesHardwareBack: boolean;
  environmentId: EnvironmentId;
  workspace: string;
  location: ReturnType<typeof fileLocation>;
  visit: (path: string) => void;
  back: () => boolean;
}) {
  const scroll = useRef<ScrollViewInstance>(null);
  const home = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.homeDirectory;
  const [draft, setDraft] = useState(location.path);
  const [error, setError] = useState(false);
  useFocusEffect(() => {
    if (!handlesHardwareBack) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (draft === location.path) return back();
      setDraft(location.path);
      setError(false);
      return true;
    });
    return () => subscription.remove();
  });
  const go = (input: string) => {
    const path = folderPath(input, home);
    setError(!path);
    if (path) {
      setDraft(path);
      visit(path);
    }
  };
  const button = (label: string, action?: () => void) => (
    <Pressable
      accessibilityRole="button"
      disabled={!action}
      onPress={action}
      className="min-h-11 min-w-11 items-center justify-center rounded-xl px-2 active:bg-subtle"
      style={{ opacity: action ? 1 : 0.35 }}
    >
      <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
        {label}
      </Text>
    </Pressable>
  );
  return (
    <View className="px-3 pt-2">
      <View className="flex-row items-center rounded-xl bg-subtle pl-3">
        <AppTextInput
          accessibilityLabel="Folder location"
          placeholder="/ or ~/folder"
          className={PLAIN_INPUT_CLASS_NAME + " min-h-11 min-w-0 flex-1"}
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            setError(false);
          }}
          selectTextOnFocus
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={(event) => go(event.nativeEvent.text)}
        />
        {button("Go", () => go(draft))}
      </View>
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-foreground">
          Enter an absolute path starting with / or ~/.
        </Text>
      ) : null}
      <View className="flex-row items-center justify-between">
        {button("Back", location.back ? back : undefined)}
        {button("Up", location.parent ? () => go(location.parent!) : undefined)}
        {button("Home", home ? () => go("~") : undefined)}
        {button("Project", () => go(workspace))}
      </View>
      <ScrollView
        horizontal
        className="h-11 grow-0"
        keyboardShouldPersistTaps="handled"
        ref={scroll}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        {location.crumbs.map(({ name, path }, index) => (
          <View key={path} className="flex-row items-center">
            {index ? <Text className="text-foreground-muted">›</Text> : null}
            {button(name, () => go(path))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
