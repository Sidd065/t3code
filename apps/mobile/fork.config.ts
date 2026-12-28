import type { ExpoConfig } from "expo/config";

const NAME = "Agent Companion";
const ANDROID_PACKAGE = "io.github.sidd065.companion";
const ICON = "./assets/fork/icon.png";
const ANDROID_ICON = {
  foregroundImage: "./assets/fork/icon-foreground.png",
  backgroundColor: "#151A2D",
} as const;

/** Changed settings of T3 Code's config plugins, by the plugin's name. */
const PLUGIN_OPTIONS: Readonly<Record<string, object>> = {
  "expo-notifications": { icon: "./assets/fork/notification-icon.png", color: "#8AB4FF" },
  "expo-quick-actions": { androidIcons: { shortcut_icon: ANDROID_ICON } },
};

/** Android installs an update only over a lower number. Version 0.1.18100 is number 118100. */
function versionCode(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => Number.parseInt(part));
  return (major * 100 + minor) * 100_000 + patch;
}

/**
 * The app under the fork's own name, so that it can be installed next to T3 Code. Without
 * AGENT_COMPANION=1 it stays T3 Code, as its tests want it.
 */
export function forkConfig(config: ExpoConfig): ExpoConfig {
  if (process.env.AGENT_COMPANION !== "1") return config;
  const isDevelopment = process.env.APP_VARIANT === "development";
  const version = config.version ?? "0.0.0";
  return {
    ...config,
    name: isDevelopment ? `${NAME} Dev` : NAME,
    slug: "agent-companion",
    scheme: isDevelopment ? "agent-companion-dev" : "agent-companion",
    icon: ICON,
    web: { favicon: ICON },
    // Its updates are releases on GitHub. Expo's servers have none for this app.
    runtimeVersion: { policy: "appVersion" },
    updates: { enabled: false },
    android: {
      ...config.android,
      package: isDevelopment ? `${ANDROID_PACKAGE}.dev` : ANDROID_PACKAGE,
      versionCode: versionCode(version),
      icon: ICON,
      adaptiveIcon: { ...ANDROID_ICON, monochromeImage: "./assets/fork/icon-mark.png" },
      // Links to T3 Code's website open T3 Code's app.
      intentFilters: [],
    },
    plugins: (config.plugins ?? []).map((plugin) => {
      const [name, options] = Array.isArray(plugin) ? plugin : [plugin];
      const changed = name === undefined ? undefined : PLUGIN_OPTIONS[name];
      return name === undefined || changed === undefined
        ? plugin
        : [name, { ...options, ...changed }];
    }),
  };
}
