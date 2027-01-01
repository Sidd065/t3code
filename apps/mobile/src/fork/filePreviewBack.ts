import type { NavigationState } from "@react-navigation/native";

// The sheet dismisses before pushing the preview. Restore it once, on its own chat's next focus.
export function restoreFilesSheet(
  navigation: {
    addListener: (event: "focus", listener: () => void) => () => void;
    getState: () => NavigationState | undefined;
  },
  thread: { readonly environmentId: string; readonly threadId: string },
  showInspector: () => void,
) {
  const unsubscribe = navigation.addListener("focus", () => {
    unsubscribe();
    const state = navigation.getState();
    const host = state?.routes[state.index];
    const params = host?.params;
    if (
      host?.name === "Thread" &&
      params &&
      "environmentId" in params &&
      "threadId" in params &&
      params.environmentId === thread.environmentId &&
      params.threadId === thread.threadId
    ) {
      showInspector();
    }
  });
}
