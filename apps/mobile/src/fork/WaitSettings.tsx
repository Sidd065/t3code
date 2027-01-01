import type { MenuAction } from "@react-native-menu/menu";
import {
  ownSettings,
  permissionTimer,
  supportsPermissionAction,
} from "@t3tools/client-runtime/fork/settings";
import type {
  ForkSettingsPatch,
  ForkWaitCategory,
  ForkWaitMinutes,
} from "@t3tools/contracts/fork/settings";
import { PERMISSION_ACTIONS, WAIT_SETTINGS, waitTimeText } from "@t3tools/shared/fork/waitText";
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
import { cn } from "../lib/cn";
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
      const digits = text.trim();
      const next = Number(digits);
      if (/^\d+$/.test(digits) && next <= LONGEST) onChange(next);
      else Dialog.alert("Invalid wait time", `Enter a whole number from 0 to ${LONGEST}.`);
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

function Waits({ title, children }: { readonly title?: string; readonly children?: ReactNode }) {
  const machines = useForkMachines();
  const own = ownSettings(machines);
  const changeSettings = useChangeForkSettings();
  const [savingPermission, setSavingPermission] = useState(false);
  if (own === null) return children ?? null;
  const { waits } = own.settings;
  const permission = permissionTimer(waits, supportsPermissionAction(own, machines));
  // A second change would otherwise copy the other control's previous value over the first.
  const savePermission = (next: NonNullable<ForkSettingsPatch["waits"]>) => {
    if (savingPermission) return Promise.resolve(false);
    setSavingPermission(true);
    return changeSettings({ waits: next }).finally(() => setSavingPermission(false));
  };
  const categories = Object.keys(WAIT_SETTINGS) as Array<
    ForkWaitCategory & keyof typeof WAIT_SETTINGS
  >;
  return (
    <ListSection
      {...(title === undefined ? {} : { title })}
      footer="How long a thread waits for you before it continues by itself. The same on all your machines."
      separated
    >
      {categories.map((category) =>
        category === "permissionRequest" ? (
          <View
            key={category}
            pointerEvents={savingPermission ? "none" : "auto"}
            accessibilityState={{ busy: savingPermission }}
          >
            <WaitRow
              title={WAIT_SETTINGS[category].title}
              outcome={`${WAIT_SETTINGS[category].outcome} ${permission.description}`}
              minutes={waits.permissionRequest}
              onChange={(minutes) => savePermission(permission.minutesPatch(minutes))}
            />
            {permission.supported ? (
              <View className="gap-2 px-4 pb-3">
                <View className="flex-row items-center gap-2">
                  <Text textRole="footnote" className="text-foreground-muted">
                    When time runs out
                  </Text>
                  {savingPermission ? <AppActivityIndicator colorClassName="accent-icon" /> : null}
                </View>
                <View className="flex-row gap-2" accessibilityRole="radiogroup">
                  {PERMISSION_ACTIONS.map(({ value, label }) => {
                    const selected = permission.action === value;
                    return (
                      <Pressable
                        key={value}
                        accessibilityLabel={label}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected, disabled: savingPermission }}
                        disabled={savingPermission}
                        className={cn(
                          "min-h-12 flex-1 flex-row items-center justify-center gap-1.5 rounded-full px-2 active:opacity-70",
                          selected ? "bg-primary" : "bg-secondary",
                        )}
                        onPress={() => {
                          if (!selected) void savePermission({ permissionAction: value });
                        }}
                      >
                        {selected ? (
                          <SymbolView
                            name="checkmark"
                            size={16}
                            tintColorClassName="accent-primary-foreground"
                          />
                        ) : null}
                        <Text
                          textRole="footnote"
                          className={cn(
                            "shrink text-center font-t3-medium",
                            selected ? "text-primary-foreground" : "text-secondary-foreground",
                          )}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </View>
        ) : (
          <WaitRow
            key={category}
            title={WAIT_SETTINGS[category].title}
            outcome={WAIT_SETTINGS[category].outcome}
            minutes={waits[category]}
            onChange={(minutes) => changeSettings({ waits: { [category]: minutes } })}
          />
        ),
      )}
    </ListSection>
  );
}

const TITLE = "When you don't answer";

/** How long a stopped thread waits for the owner. T3 Code's own servers keep its settings about limits. */
export function WaitSettings({ children }: { readonly children: ReactNode }) {
  return <Waits title={TITLE}>{children}</Waits>;
}

export function WaitSettingsSheet({ onClose }: { readonly onClose: () => void }) {
  return (
    <Sheet title={TITLE} onClose={onClose} fullHeight>
      <SheetFormScrollView>
        <Waits />
      </SheetFormScrollView>
    </Sheet>
  );
}
