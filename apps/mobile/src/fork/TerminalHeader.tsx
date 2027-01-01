import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View, useWindowDimensions } from "react-native";
import { AndroidHeaderIconButton } from "../components/ui/AndroidScreenHeader.android";
import { AppText } from "../components/ui/AppText";
import { usePaneRole } from "../components/ui/Pane";
import { useAndroidControlSizing } from "../components/ui/useAndroidControlSizing";
import { WorkspaceConnectionTitle } from "../features/home/WorkspaceConnectionTitle";
import { WorkspaceBrandTitle } from "../features/layout/workspace/WorkspaceBrandTitle";

// The Android workspace bar hosts the title, search and filter in separate native slots.
// Keep the terminal target inside the title slot, including in the narrow tablet sidebar.
export function TerminalHeader(props: {
  connected: boolean;
  accessibilityLabel: string;
  onOpenEnvironments: () => void;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const { width } = useWindowDimensions();
  const { scale } = useAndroidControlSizing();
  const compact = usePaneRole() === "sidebar" || width < 356 * scale;
  return (
    <View className="flex-1 flex-row items-center">
      <View className="min-w-0 flex-1 overflow-hidden">
        {compact ? (
          <WorkspaceConnectionTitle
            grow
            onPress={props.onOpenEnvironments}
            brand={
              <AppText
                textRole="title"
                role="heading"
                numberOfLines={1}
                accessibilityLabel={props.accessibilityLabel}
                className="text-header-foreground"
              >{gt`Chats`}</AppText>
            }
          />
        ) : (
          <WorkspaceBrandTitle
            accessibilityLabel={props.accessibilityLabel}
            onOpenEnvironments={props.onOpenEnvironments}
          />
        )}
      </View>
      {props.connected ? (
        <AndroidHeaderIconButton
          accessibilityLabel="Terminals"
          icon="terminal"
          onPress={() => navigation.navigate("Terminals", {})}
        />
      ) : null}
    </View>
  );
}
