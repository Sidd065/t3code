import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListSection } from "../components/ui/ListSection";
import { Progress } from "../components/ui/Progress";
import { Sheet } from "../components/ui/Sheet";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";
import { type AppUpdate, appUpdates, releaseNotesUrl, stopUpdate } from "./appUpdate";

/** The update that is running. Closing the sheet stops it. */
export function AppUpdateSheet({ update: { version, step } }: { readonly update: AppUpdate }) {
  const text = step.kind === "downloading" ? `Downloading… ${step.percent}%` : "Installing…";
  return (
    <Sheet title={`Update to ${version}`} onClose={stopUpdate}>
      <SheetFormScrollView>
        <ListSection
          problem={step.kind === "stopped" ? step.reason : undefined}
          footer="The app closes while Android installs the update. A notification leads back to it."
        >
          {step.kind === "stopped" ? (
            <ListActionRow
              icon="arrow.clockwise"
              label="Try again"
              onPress={() => appUpdates?.install(version)}
            />
          ) : (
            <View className="gap-3 p-4">
              <Text className="text-foreground">{text}</Text>
              <Progress
                percent={step.kind === "downloading" ? step.percent : undefined}
                label={text}
              />
            </View>
          )}
        </ListSection>
        <ListSection>
          <ListActionRow
            icon="doc.text"
            label="What is new"
            onPress={() => void tryOpenExternalUrl(releaseNotesUrl(version))}
          />
        </ListSection>
      </SheetFormScrollView>
    </Sheet>
  );
}
