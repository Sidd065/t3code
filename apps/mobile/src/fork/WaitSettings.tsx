import type { MenuAction } from "@react-native-menu/menu";
import { ownSettings } from "@t3tools/client-runtime/fork/settings";
import type {
  ForkSettings,
  ForkWaitCategory,
  ForkWaitMinutes,
} from "@t3tools/contracts/fork/settings";
import { WAIT_SETTINGS, waitTimeText } from "@t3tools/shared/fork/waitText";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import * as Dialog from "../components/ui/Dialog";
import { ListRowLayout } from "../components/ui/ListRowLayout";
import { ListSection } from "../components/ui/ListSection";
import { Menu } from "../components/ui/Menu";
import { Sheet } from "../components/ui/Sheet";
import { SheetFormScrollView } from "../components/ui/SheetFormScrollView";
import { useChangeForkSettings, useForkMachines } from "./state";

const CHOICES: ReadonlyArray<ForkWaitMinutes> = [0, 5, 10, 30, 60, 240, 1440, null];
const LONGEST = 525_600;

function askForMinutes(title: string, minutes: ForkWaitMinutes, onChange: (to: number) => void) {
  Dialog.prompt({
    title,
    message: "Minutes until the thread continues by itself",
    initialValue: String(minutes ?? 10),
    confirmText: "Save",
    onConfirm: (text) => {
      const next = Math.round(Number(text.trim().replace(",", ".")));
      if (text.trim() !== "" && next >= 0 && next <= LONGEST) onChange(next);
      else Dialog.alert("That is no number of minutes", `Enter a number up to ${LONGEST}.`);
    },
  });
}

function WaitRow({
  title,
  outcome,
  minutes,
  onChange,
}: {
  readonly title: string;
  readonly outcome: string;
  readonly minutes: ForkWaitMinutes;
  readonly onChange: (minutes: ForkWaitMinutes) => Promise<boolean>;
}) {
  const [isSaving, setIsSaving] = useState(false);
  const value = waitTimeText(minutes);
  const change = async (to: ForkWaitMinutes) => {
    if (to === minutes) return;
    setIsSaving(true);
    await onChange(to);
    setIsSaving(false);
  };
  const isPreset = CHOICES.includes(minutes);
  const actions: MenuAction[] = [
    ...CHOICES.map((choice, index): MenuAction => ({
      id: String(index),
      title: waitTimeText(choice),
      state: choice === minutes ? "on" : "off",
    })),
    {
      id: "other",
      title: isPreset ? "Other…" : `Other (${value.toLowerCase()})…`,
      state: isPreset ? "off" : "on",
    },
  ];
  return (
    <Menu
      actions={actions}
      onPressAction={({ nativeEvent: { event } }) => {
        if (event === "other") askForMinutes(title, minutes, (to) => void change(to));
        else void change(CHOICES[Number(event)] ?? null);
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${value}`}
        accessibilityHint={outcome}
        disabled={isSaving}
        className="active:opacity-70"
      >
        <ListRowLayout
          label={title}
          description={outcome}
          accessory={
            <View className="flex-row items-center gap-2">
              {isSaving ? <AppActivityIndicator colorClassName="accent-icon" /> : null}
              <Text textRole="footnote" className="text-foreground-muted">
                {value}
              </Text>
              <SymbolView
                name="chevron.down"
                size={14}
                tintColorClassName="accent-chevron"
                type="monochrome"
              />
            </View>
          }
        />
      </Pressable>
    </Menu>
  );
}

function Waits({
  waits,
  title,
}: {
  readonly waits: ForkSettings["waits"];
  readonly title?: string;
}) {
  const changeSettings = useChangeForkSettings();
  const categories = Object.keys(WAIT_SETTINGS) as Array<
    ForkWaitCategory & keyof typeof WAIT_SETTINGS
  >;
  return (
    <ListSection
      {...(title === undefined ? {} : { title })}
      footer="How long a thread waits for you before it continues by itself. The same on all your machines."
      separated
    >
      {categories.map((category) => (
        <WaitRow
          key={category}
          title={WAIT_SETTINGS[category].title}
          outcome={WAIT_SETTINGS[category].outcome}
          minutes={waits[category]}
          onChange={(minutes) => changeSettings({ waits: { [category]: minutes } })}
        />
      ))}
    </ListSection>
  );
}

const TITLE = "When you don't answer";

/** How long a stopped thread waits for the owner. T3 Code's own servers keep its settings about limits. */
export function WaitSettings({ children }: { readonly children: ReactNode }) {
  const own = ownSettings(useForkMachines());
  return own === null ? children : <Waits title={TITLE} waits={own.settings.waits} />;
}

export function WaitSettingsSheet({ onClose }: { readonly onClose: () => void }) {
  const own = ownSettings(useForkMachines());
  return (
    <Sheet title={TITLE} onClose={onClose} fullHeight>
      <SheetFormScrollView>
        {own === null ? null : <Waits waits={own.settings.waits} />}
      </SheetFormScrollView>
    </Sheet>
  );
}
