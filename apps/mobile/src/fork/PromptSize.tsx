import { useFocusEffect } from "@react-navigation/native";
import { useState } from "react";
import { BackHandler, Platform, Pressable } from "react-native";
import { SymbolView } from "../components/ui/AppSymbol";

export function usePromptSize(key: string, viewport: number | undefined, focus: () => void) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const full = expanded === key && viewport !== undefined;
  const [extra, setExtra] = useState(0);
  const collapse = () => setExpanded(null);
  useFocusEffect(() => {
    if (!full) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      collapse();
      return true;
    });
    return () => sub.remove();
  });
  return {
    full,
    collapse,
    setExtra,
    height: full ? Math.max(52, viewport - extra) : undefined,
    button:
      Platform.OS === "android" && viewport !== undefined ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={full ? "Collapse prompt" : "Expand prompt"}
          className="size-11 items-center justify-center rounded-full active:bg-subtle"
          onPress={() => {
            if (full) collapse();
            else {
              setExpanded(key);
              focus();
            }
          }}
        >
          <SymbolView
            name={
              full ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
            }
            size={19}
            tintColorClassName="accent-foreground"
          />
        </Pressable>
      ) : null,
  };
}
