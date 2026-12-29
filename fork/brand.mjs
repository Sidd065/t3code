#!/usr/bin/env node
// Turns a build copy of this repository into Agent Companion: its own name, pictures, links and
// identifiers (see TRADEMARK.md). The repository keeps T3 Code's texts, so its releases merge.
//
//   node fork/brand.mjs                    in a detached checkout: changes the files in place
//   node fork/brand.mjs check <folder>...  looks for T3 Code's name in finished programs
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { MARK } from "./brand/mark.mjs";

const ROOT = NodePath.join(import.meta.dirname, "..");
const PICTURES = NodePath.join(import.meta.dirname, "brand/pictures");
const NAME = "Agent Companion";
const OWNER = "Sidd065";
const REPOSITORY = `https://github.com/${OWNER}/t3code`;
const SOURCE = `${REPOSITORY}/blob/agent-companion`;
const APP_ID = "io.github.sidd065.companion";
/** Starts the links that open the apps, as the phone app has it too. */
const SCHEME = "agent-companion";
const WINDOW_ID = "io.github.sidd065.Companion";
/** agentc's package is called agent-companion. Both can be installed at the same time. */
const DESKTOP_PROGRAM = "agent-companion-desktop";
const DESKTOP_FOLDER = `${NAME} Desktop`;
const UNOFFICIAL =
  "An unofficial fork based on the T3 Code source code. Not affiliated with, endorsed by or maintained by T3 Tools, Inc.";

const SHIPPED = /^(?:apps\/(?:desktop|mobile|server|web)|assets|native|packages|scripts|skills)\//;
const NOT_SHIPPED = [
  /\.(?:test|story|e2e|bench)\.[cm]?[jt]sx?$/,
  /\/(?:stories|testkit|fixtures|benchmarks|test|tests|bench)\//,
  /^scripts\/(?:metrics|scenarios|mobile-|dev-|e2e|npm-launcher)/,
  /^(?!skills\/).*\.md$/,
  /\/LICENSE[^/]*$/,
  /^apps\/web\/vercel\.ts$/,
  /\.(?:png|jpe?g|webp|gif|ico|icns|avif|woff2?|ttf|otf|mp3|wav|mp4|webm|glb|wasm|a|so|tgz|zip|bin)$/,
];

/** Applied to every shipped text file, in this order. */
const TEXT_RULES = [
  [/https:\/\/t3\.codes\/install\.sh/g, `${REPOSITORY}/releases/latest/download/install.sh`],
  [/https:\/\/t3\.codes\/(?:install\.ps1|download|mobile)\b/g, `${REPOSITORY}/releases/latest`],
  [/https:\/\/t3\.codes\/docs\/([a-z-]+)/g, `${SOURCE}/docs/user/$1.md`],
  [/https:\/\/t3\.codes\/privacy-policy/g, `${REPOSITORY}#privacy`],
  [/https:\/\/t3\.codes\/terms-of-service(?:#[a-z]+)?/g, `${SOURCE}/LICENSE`],
  [/https:\/\/ingest\.t3\.codes/g, "https://telemetry.invalid"],
  [/(?:nightly\.|latest\.)?app\.t3\.codes/g, "app.agent-companion.invalid"],
  [/https:\/\/t3\.codes(?![\w./-])/g, REPOSITORY],
  [/\b(noreply@|hello@|clerk\.)t3\.codes/g, "$1agent-companion.invalid"],
  [
    /https:\/\/(?:apps\.apple\.com\/(?:[\w-]+\/)*id6787819824|play\.google\.com\/store\/apps\/details\?id=com\.t3tools\.t3code)/g,
    `${REPOSITORY}/releases/latest`,
  ],
  // The package t3 on npm is T3 Code itself.
  [/sudo npx t3 browser setup/g, "sudo $(command -v t3) browser setup"],
  [/\bnpx t3@latest\b/g, `curl -fsSL ${REPOSITORY}/releases/latest/download/install.sh | sh`],
  [/\bnpx t3(?:@\$\{target\.descriptor\.serverVersion\}|\b(?!@))/g, "t3"],
  // T3's list of models stays: it names new models before a release here does.
  [/pingdotgg\/t3code(?!\/main\/apps\/server\/src\/provider\/model-manifest)/g, `${OWNER}/t3code`],
  [/T3%20Code/g, encodeURIComponent(NAME)],
  [/\b([Aa]) T3 Code\b/g, `$1n ${NAME}`],
  [/T3[ -]Code\b/g, NAME],
  [/\bT3 Tools\b/g, NAME],
  // T3 Connect and T3 Chat are services of T3. The accounts and the relay belong to them.
  [/\b([Aa]) T3(?=(?:['’]s)? (?!Connect\b|Chat\b|[Aa]ccount\b|relay\b)[A-Za-z])/g, `$1n ${NAME}`],
  [/\bT3(?=(?:['’]s)? (?!Connect\b|Chat\b|[Aa]ccount\b|relay\b)[A-Za-z])/g, NAME],
  [/\bapp: "T3"/g, `app: "${NAME}"`],
  // Links that open the apps. The names of saved data begin with the same word and stay.
  [/\bt3code((?:-[a-z]+)?:\/\/)/g, `${SCHEME}$1`],
  [/(["'])t3code((?:-[a-z]+)?:)\1/g, `$1${SCHEME}$2$1`],
  [/(scheme\w*\W{1,6}["'])t3code\b/gi, `$1${SCHEME}`],
  [/(schemes: \["[a-z-]+", ")t3code-/g, `$1${SCHEME}-`],
  [/\/\^t3code\(/g, `/^${SCHEME}(`],
  [/com\.t3tools\.T3Code\.KdeCapture/g, `${WINDOW_ID}.KdeCapture`],
  // The wordmark, also as Android writes it.
  [/M33\.4509[ ,]93V47\.56H15\.5309V37[^"'\\]*?93\.96Z/g, MARK],
];
const rename = (text) => {
  let result = text;
  for (const [pattern, replacement] of TEXT_RULES) result = result.replace(pattern, replacement);
  return result;
};

/**
 * Single places, after the text rules: [file, [T3 Code's text, what it becomes]...]. Each text must
 * be there exactly once, so that a merge which changed the place stops the build.
 */
const EDITS = [
  // Nothing is reported to T3, and nobody is asked for a star or a rating.
  [
    "packages/shared/src/otelEnvironment.ts",
    [
      'if (T3CODE_TRUE.includes(read("DO_NOT_TRACK"))) return locked("off", "DO_NOT_TRACK");',
      'return locked("off", "this version");',
    ],
  ],
  [
    "packages/contracts/src/settings.ts",
    [
      'withDecodingDefaultKey(Effect.succeed("on-request" as const))',
      'withDecodingDefaultKey(Effect.succeed("off" as const))',
    ],
  ],
  [
    "apps/server/src/environment/ServerEnvironment.ts",
    ["agentFeedback: true,", "agentFeedback: false,"],
    // Asks npm for the newest version of T3 Code.
    ["npmReleaseLookup: true,", "npmReleaseLookup: false,"],
  ],
  [
    "packages/client-runtime/src/githubStarPrompt.ts",
    [
      "(sent: number): boolean => sent > PROMPTS_BEFORE_ASKING;",
      "(_sent: number): boolean => false;",
    ],
  ],
  [
    "apps/mobile/src/features/app-store/reviewPrompt.ts",
    ["if (await StoreReview.isAvailableAsync()) await StoreReview.requestReview();", ""],
  ],

  // There is no hosted web app. A pairing link names the machine itself.
  [
    "packages/client-runtime/src/environmentAccess.ts",
    [
      'if (new URL(endpointUrl).protocol !== "https:") {\n    return null;\n  }\n  const url = new URL("/pair", hostedAppUrl);',
      'if (hostedAppUrl.endsWith(".invalid")) return null;\n  const url = new URL("/pair", hostedAppUrl);',
    ],
  ],

  [
    "apps/server/src/auth/McpOAuth.ts",
    ["connectAllowed ? hostedAppUrl : requestUrls(request).issuer", "requestUrls(request).issuer"],
  ],
  [
    "packages/shared/src/codexAuthHandoff.ts",
    [
      '`${development ? "t3code-dev" : "t3code"}://auth/codex`',
      `\`\${development ? "${SCHEME}-dev" : "${SCHEME}"}://auth/codex\``,
    ],
  ],

  // What works only through T3 Connect is not shown, because this version has no access to it.
  [
    "apps/web/src/components/CommandPalette.tsx",
    [
      'actionItems.push({\n    kind: "action",\n    value: "action:use-in-another-app",',
      'if (false) actionItems.push({\n    kind: "action",\n    value: "action:use-in-another-app",',
    ],
  ],
  [
    "apps/web/src/components/settings/AccessClientsSettings.tsx",
    [
      '{single === null ? null : (\n              <Button size="xs" variant="outline" onClick={() => openUseInAnotherApp(single)}>',
      '{true ? null : (\n              <Button size="xs" variant="outline" onClick={() => openUseInAnotherApp(single)}>',
    ],
  ],
  [
    "apps/web/src/components/settings/LabsSettingsPanel.tsx",
    ["{hasCloudPublicConfig() ? <GuestLinksRowWithSignIn /> : <GuestLinksRow />}", ""],
  ],
  [
    "apps/web/src/components/settings/settingsSearch.ts",
    [
      '  {\n    id: "guest-links",\n    title: msg("Guest links"),\n    to: "/settings/labs",\n    scope: "environment-defaults",\n    searchTerms: [msg("beta share guest invite link teammate watch t3 connect tunnel")],\n  },\n',
      "",
    ],
    ['      "host-request-notifications",\n', ""],
  ],
  [
    "apps/web/src/components/settings/SettingsPanels.tsx",
    [
      '{isElectron ? (\n          <SettingsRow\n            {...setting("host-request-notifications")}',
      '{false ? (\n          <SettingsRow\n            {...setting("host-request-notifications")}',
    ],
  ],
  [
    "apps/web/src/components/settings/settingsSearch.ts",
    [
      '  {\n    id: "host-request-notifications",\n    title: msg("T3 Connect join requests"),\n    to: "/settings/general",\n    desktopOnly: true,\n    searchTerms: [msg("Add machine")],\n  },\n',
      "",
    ],
  ],
  [
    "apps/web/src/components/settings/ConnectionsSettings.tsx",
    [
      "gt`Only this machine can connect, plus your own devices when T3 Connect is on.`",
      '"Only this machine can connect."',
    ],
    ["such as T3 Connect or Tailscale HTTPS, keep", "such as Tailscale HTTPS, keep"],
  ],
  [
    "apps/server/src/cli/pair.ts",
    ["\\`, or connect this machine with T3 Connect: \\`${this.connectCommand}\\`.`", "\\`.`"],
    [
      "re-run with --tailscale or use T3 Connect.",
      "re-run with --tailscale or give this machine a tunnel of its own.",
    ],
  ],
  [
    "packages/client-runtime/src/webhookAddress.ts",
    [
      "Link this environment to T3 Connect for a public URL.",
      "This environment has no address yet.",
    ],
    [
      "Only this computer can call this address. Link T3 Connect for a public URL.",
      "Only this computer can call this address.",
    ],
    [
      "for example over Tailscale or your own proxy. Link T3 Connect for a public URL.",
      "for example over Tailscale or your own proxy.",
    ],
  ],

  // There is one kind of release.
  [
    "apps/web/src/components/settings/SettingsPanels.tsx",
    [
      '{hasDesktopBridge ? (\n        <SettingsRow\n          {...setting("update-track")}',
      '{false ? (\n        <SettingsRow\n          {...setting("update-track")}',
    ],
  ],
  [
    "apps/web/src/components/settings/settingsSearch.ts",
    [
      '  {\n    id: "update-track",\n    title: msg("Update track"),\n    to: "/settings/about",\n    searchTerms: [msg("release channel stable latest nightly prerelease")],\n    releaseChannelOnly: true,\n  },\n',
      "",
    ],
  ],

  // Names and marks.
  [
    "apps/web/src/components/sidebar/SidebarChrome.tsx",
    ['<T3Wordmark aria-label="T3"', "<T3Wordmark aria-hidden"],
    ['{"Code"}', `{"${NAME}"}`],
  ],
  ["apps/web/src/components/ui/standalone-page.tsx", [">Code</span>", `>${NAME}</span>`]],
  ["apps/web/src/components/chat/ThreadDetailsMachineLoad.tsx", [">T3</span>", ">App</span>"]],
  [
    "apps/web/src/branding.logic.ts",
    [
      'input.stageLabel.trim().toLowerCase() === "latest"',
      '["latest", "beta"].includes(input.stageLabel.trim().toLowerCase())',
    ],
  ],
  ["apps/server/src/provider/codexAuthCallback.raw.html", ["<strong>T3</strong> Code", NAME]],
  [
    "apps/mobile/src/components/T3Wordmark.tsx",
    ['accessibilityLabel="T3"', `accessibilityLabel="${NAME}"`],
  ],
  [
    "apps/mobile/src/components/CompactBrandTitle.tsx",
    ['WORDMARK_SUFFIX = "Code"', `WORDMARK_SUFFIX = "${NAME}"`],
  ],
  [
    "apps/mobile/src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    ['kind: "monogram", text: "T3"', 'kind: "monogram", text: "AC"'],
  ],
  [
    "apps/mobile/src/widgets/SubscriptionUsage.android.tsx",
    ["Tap to connect in T3", `Tap to connect in ${NAME}`],
    ["more in T3`", `more in ${NAME}\``],
  ],
  [
    "apps/mobile/src/widgets/SubscriptionUsage.tsx",
    ['"Open T3"', `"Open ${NAME}"`],
    ["Tap to connect in T3", `Tap to connect in ${NAME}`],
    ["more in T3`", `more in ${NAME}\``],
  ],

  // What the apps say about themselves. T3 Code's store pages and legal texts are not about them.
  [
    "apps/web/src/components/settings/SettingsPanels.tsx",
    [
      "{gt`Notices for dependencies, assets, and optional tools used by T3 Code.`}",
      `"${UNOFFICIAL} The licenses of everything in it are here."`,
    ],
    [
      "gt`How we handle your data, including the pseudonymous product usage data T3 Code collects.`",
      '"This version collects no usage data. See what it sends, and to whom."',
    ],
    [
      "{gt`See your agents, import projects, and set up your phone.`}",
      '"See your agents and import projects."',
    ],
  ],
  [
    "apps/web/src/components/settings/MobileAppSettingsRow.tsx",
    [
      '  {\n    label: msg("iPhone and iPad"),\n    store: "App Store",\n    url: "https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824",\n    Icon: AppleIcon,\n  },\n',
      "",
    ],
    ['store: "Google Play"', 'store: "GitHub"'],
  ],
  [
    "apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx",
    [
      'title={gt({ context: "settings section about this mobile app" })`App`}>',
      `title={gt({ context: "settings section about this mobile app" })\`App\`} footer="${UNOFFICIAL}">`,
    ],
    [
      '      <SettingsRow\n        icon="star"\n        label={gt`Rate T3 Code`}\n        onPress={() => void tryOpenExternalUrl(storeReviewUrl(storePlatform))}\n      />\n',
      "",
    ],
    [
      '<SettingsRow icon="doc.text" label={gt`Legal`} fullScreenTarget="SettingsLegal" />',
      `<SettingsRow icon="doc.text" label={gt\`Privacy policy\`} onPress={() => void tryOpenExternalUrl("${REPOSITORY}#privacy")} />`,
    ],
  ],
  [
    "apps/desktop/src/window/DesktopFrontendPages.ts",
    [
      "Use at your own risk. T3 Tools’ liability is limited.",
      "Use at your own risk. There is no warranty.",
    ],
    ['msg("Terms of Service")', 'msg("License")'],
  ],
  [
    "apps/web/src/components/InstallT3Commands.tsx",
    ["macOS, Linux</p>", "Linux</p>"],
    [
      '      <p className="text-xs text-muted-foreground">Windows (PowerShell)</p>\n      <CommandBlock command="irm https://t3.codes/install.ps1 | iex" />\n',
      "",
    ],
  ],
  [
    "scripts/install.sh",
    ["'██████████ ████████ '", "''"],
    ["'    ███       ▄██▀       T3 Code'", `'${NAME}'`],
    ["'    ███       ████▄ ' \"$reset\"", "'' \"$reset\""],
    ["'    ███    ▄     ███'", "''"],
    ["'    ███    ███████▀ '", "''"],
    [
      "; releases before the self-contained CLI can only be installed with \\`npm install -g t3@${version}\\`",
      "",
    ],
  ],

  // The phone app belongs to no account at Expo.
  [
    "apps/mobile/app.config.ts",
    ['  owner: "pingdotgg",\n', ""],
    // Without any number, its error reporter stops the app at the start, although it sends nothing.
    [
      'projectId: "d763fcb8-d37c-41ea-a773-b54a0ab4a454"',
      'projectId: "00000000-0000-0000-0000-000000000000"',
    ],
  ],

  // The desktop app beside agentc's and beside T3 Code's.
  [
    "apps/desktop/package.json",
    ['"productName": "T3 Code (Beta)"', `"productName": "${DESKTOP_FOLDER}"`],
  ],
  [
    "apps/desktop/src/app/DesktopEnvironment.ts",
    [
      "displayName: `${APP_BASE_NAME} (${stageLabel})`",
      'displayName: stageLabel === "Beta" ? APP_BASE_NAME : `${APP_BASE_NAME} (${stageLabel})`',
    ],
    [
      'isDevelopment ? "com.t3tools.t3code.dev" : "com.t3tools.t3code"',
      `isDevelopment ? "${APP_ID}.dev" : "${APP_ID}"`,
    ],
  ],
  [
    "apps/desktop/src/app/DesktopAppIdentity.ts",
    [
      "`${environment.branding.baseName} ${environment.branding.stageLabel}`",
      "environment.branding.baseName",
    ],
  ],
  [
    "apps/desktop/src/app/DesktopEarlyElectronStartup.ts",
    [
      '"com.t3tools.T3Code.Development.desktop" : "com.t3tools.T3Code.desktop"',
      `"${WINDOW_ID}.Development.desktop" : "${WINDOW_ID}.desktop"`,
    ],
  ],
  [
    "apps/desktop/src/updates/DesktopUpdates.ts",
    ['feed.owner === "pingdotgg"', `feed.owner === "${OWNER}"`],
  ],
  [
    "scripts/build-desktop-artifact.ts",
    ['DESKTOP_APP_ID = "com.t3tools.t3code"', `DESKTOP_APP_ID = "${APP_ID}"`],
    [
      'artifactName: "T3-Code-${version}-${arch}.${ext}"',
      'artifactName: "Agent-Companion-${version}-${arch}.${ext}"',
    ],
    [
      'updateChannel === "nightly" ? "T3-Code-Nightly-${arch}.${ext}" : "T3-Code-${arch}.${ext}"',
      '"Agent-Companion-${arch}.${ext}"',
    ],
    ['executableName: "t3code"', `executableName: "${DESKTOP_PROGRAM}"`],
    [
      'maintainer: "T3 Tools <hello@t3.codes>"',
      `maintainer: "${OWNER} <78248734+${OWNER}@users.noreply.github.com>"`,
    ],
    [
      'StartupWMClass: "com.t3tools.T3Code"',
      `Name: "${NAME}",\n          StartupWMClass: "${WINDOW_ID}"`,
    ],
    [
      'resources/linux/com.t3tools.t3code.metainfo.xml")}=/usr/share/metainfo/com.t3tools.t3code.metainfo.xml',
      `resources/linux/com.t3tools.t3code.metainfo.xml")}=/usr/share/metainfo/${APP_ID}.metainfo.xml`,
    ],
    ["=/usr/share/doc/t3code/copyright", `=/usr/share/doc/${DESKTOP_PROGRAM}/copyright`],
    [
      'name: "t3code",\n    version: appVersion,',
      `name: "${DESKTOP_PROGRAM}",\n    version: appVersion,`,
    ],
    [
      'continue working remotely.",\n    license: "MIT"',
      `continue working remotely. ${UNOFFICIAL}",\n    license: "MIT"`,
    ],
    ['author: "T3 Tools"', `author: "${OWNER}"`],
  ],
  [
    "apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml",
    ["<id>com.t3tools.t3code</id>", `<id>${APP_ID}</id>`],
    ['<developer id="com.t3tools">', '<developer id="io.github.sidd065">'],
    ["<name>T3 Tools Inc.</name>", `<name>${OWNER}</name>`],
    [
      '<launchable type="desktop-id">t3code.desktop</launchable>',
      `<launchable type="desktop-id">${DESKTOP_PROGRAM}.desktop</launchable>`,
    ],
    ['<icon type="stock">t3code</icon>', `<icon type="stock">${DESKTOP_PROGRAM}</icon>`],
    ["<binary>t3code</binary>", `<binary>${DESKTOP_PROGRAM}</binary>`],
    [
      "Connect from desktop, web, or mobile to continue working remotely.",
      `Connect from desktop, web, or mobile to continue working remotely.\n    </p>\n    <p>\n      ${UNOFFICIAL}`,
    ],
  ],

  // T3 builds its server for ARM on an ARM machine.
  [
    "apps/server/vite.config.ts",
    [
      '  "linux-x64": { platform: "linux", arch: "x64" },\n',
      '  "linux-arm64": { platform: "linux", arch: "arm64" },\n  "linux-x64": { platform: "linux", arch: "x64" },\n',
    ],
  ],
];

/** T3's pictures by the end of their name. An unknown one stops the build. */
const ICONS = [
  [/macos-1024\.png$/, "icon-mac-1024.png"],
  [/-1024\.png$/, "icon-1024.png"],
  [/favicon-16x16\.png$/, "icon-16.png"],
  [/favicon-32x32\.png$/, "icon-32.png"],
  [/apple-touch-(?:180|icon)\.png$/, "icon-touch-180.png"],
  [/icon-192x192\.png$/, "icon-192.png"],
  [/icon-512x512\.png$/, "icon-512.png"],
  [/\.ico$/, "icon.ico"],
  [/^assets\/prod\/logo\.svg$/, "icon.svg"],
  // Only Apple's Icon Composer reads these.
  [/\.icon\//, null],
];
const OTHER_PICTURES = {
  "apps/mobile/assets/android-icon-foreground.png": "apps/mobile/assets/fork/icon-foreground.png",
  "apps/mobile/assets/android-icon-mark.png": "apps/mobile/assets/fork/icon-mark.png",
  "apps/mobile/assets/android-notification-icon.png":
    "apps/mobile/assets/fork/notification-icon.png",
  "apps/mobile/assets/welcome-motion/mark.png": "fork/brand/pictures/welcome-dark.png",
  "apps/mobile/assets/welcome-motion/light/mark.png": "fork/brand/pictures/welcome-light.png",
};

/** They tell a phone that T3's own apps may open a machine's links. */
const REMOVED = [
  "apps/web/public/.well-known/apple-app-site-association.json",
  "apps/web/public/.well-known/assetlinks.json",
];

const LEFTOVER =
  /T3[ -]Code\b|T3%20Code|\bT3 Tools\b|\bt3\.codes|pingdotgg|M33\.4509[ ,]93V47|\bt3code(?:-[a-z]+)?:(?:\/\/|["'])|id6787819824|\bnpx t3\b/g;
/** Texts that may stay: facts about where the code comes from, and names nobody sees. */
const MAY_STAY = [
  UNOFFICIAL,
  "raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/provider/model-manifest",
  "pingdotgg/audio.cpp",
  "https://t3.codes/schema/t3.json",
  "`t3.codes/docs`",
  "snap-shot@t3.codes",
  // T3 Code's changes to other people's packages say so.
  "atched in T3 Code",
];
/** The phone app's program contains its list of licences. The others keep theirs in a file. */
const PHONE_PROGRAM = /index\.android\.bundle$/;
const LICENCES = [
  "Copyright (c) 2026 T3 Tools Inc.",
  "https://github.com/pingdotgg/react-native-screens/",
  "https://github.com/pingdotgg/t3code",
];

const git = (...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });

function leftovers(text, mayStay = MAY_STAY) {
  let rest = text;
  for (const allowed of mayStay) rest = rest.replaceAll(allowed, "");
  return [...rest.matchAll(LEFTOVER)].map((match) =>
    rest.slice(Math.max(0, match.index - 60), match.index + 60).replace(/\s+/g, " "),
  );
}

function report(found) {
  if (found.length === 0) return;
  for (const { file, places } of found.slice(0, 40)) {
    console.error(
      `${file}\n${places
        .slice(0, 5)
        .map((place) => `    …${place}…`)
        .join("\n")}`,
    );
  }
  console.error(`T3 Code's name is left in ${found.length} files.`);
  process.exit(1);
}

function checkPrograms(folders) {
  const found = [];
  const visit = (path) => {
    const stats = NodeFS.lstatSync(path);
    if (stats.isDirectory()) {
      for (const entry of NodeFS.readdirSync(path)) visit(NodePath.join(path, entry));
    } else if (stats.isFile() && !/(?:\.map|third-party-licenses\.json)$/.test(path)) {
      // The phone app keeps some texts with two bytes a letter.
      const text = NodeFS.readFileSync(path, "latin1").replaceAll("\0", "");
      const mayStay = PHONE_PROGRAM.test(path) ? [...MAY_STAY, ...LICENCES] : MAY_STAY;
      const places = leftovers(text, mayStay);
      if (places.length > 0) found.push({ file: path, places });
    }
  };
  for (const folder of folders) visit(folder);
  report(found);
  console.log("T3 Code's name is nowhere in the finished programs.");
}

function brand() {
  try {
    const branch = git("symbolic-ref", "-q", "--short", "HEAD").trim();
    console.error(`This checkout is on the branch ${branch}. Run this in a detached build copy.`);
    process.exit(1);
  } catch {
    // Detached, as a build copy is.
  }
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  const shipped = files.filter(
    (file) => SHIPPED.test(file) && !NOT_SHIPPED.some((pattern) => pattern.test(file)),
  );
  const texts = new Map();
  for (const file of shipped) {
    const path = NodePath.join(ROOT, file);
    if (!NodeFS.existsSync(path) || !NodeFS.lstatSync(path).isFile()) continue;
    const before = NodeFS.readFileSync(path, "utf8");
    if (before.includes("\0")) continue;
    texts.set(file, { before, after: rename(before) });
  }

  const problems = [];
  for (const [file, ...changes] of EDITS) {
    const text = texts.get(file);
    if (text === undefined) {
      problems.push(`${file}: not there`);
      continue;
    }
    for (const [from, to] of changes) {
      const old = rename(from);
      const count = text.after.split(old).length - 1;
      if (count === 1) text.after = text.after.replace(old, () => to);
      else problems.push(`${file}: ${count} times instead of once: ${from.slice(0, 90)}`);
    }
  }
  const pictures = Object.entries(OTHER_PICTURES).map(([file, picture]) => [
    file,
    NodePath.join(ROOT, picture),
  ]);
  for (const file of files) {
    if (!/^(?:assets|apps\/web\/public)\/.*\.(?:png|ico|svg)$/.test(file)) continue;
    const icon = ICONS.find(([pattern]) => pattern.test(file));
    if (icon === undefined) problems.push(`${file}: a picture this script does not know`);
    else if (icon[1] !== null) pictures.push([file, NodePath.join(PICTURES, icon[1])]);
  }
  for (const file of [...pictures.map(([picture]) => picture), ...REMOVED]) {
    if (!files.includes(file)) problems.push(`${file}: not there`);
  }
  if (problems.length > 0) {
    console.error(`T3 Code changed places that fork/brand.mjs names:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }

  let changed = 0;
  for (const [file, { before, after }] of texts) {
    if (before === after) continue;
    NodeFS.writeFileSync(NodePath.join(ROOT, file), after);
    changed += 1;
  }
  for (const [file, picture] of pictures) NodeFS.copyFileSync(picture, NodePath.join(ROOT, file));
  for (const file of REMOVED) NodeFS.rmSync(NodePath.join(ROOT, file), { force: true });

  // T3 Code's own license goes into the lists of licenses, with the others.
  const licensesPath = NodePath.join(ROOT, "third-party-licenses.config.json");
  const config = JSON.parse(NodeFS.readFileSync(licensesPath, "utf8"));
  config.customNotices.unshift({
    name: "T3 Code",
    bundles: ["desktop", "mobile", "web"],
    license: "MIT",
    sourceUrl: "https://github.com/pingdotgg/t3code",
    noticeFile: "LICENSE",
  });
  NodeFS.writeFileSync(licensesPath, `${JSON.stringify(config, null, 2)}\n`);

  report(
    [...texts].flatMap(([file, { after }]) => {
      const places = leftovers(after);
      return places.length === 0 ? [] : [{ file, places }];
    }),
  );
  console.log(`${NAME}: changed ${changed} files and ${pictures.length} pictures.`);
}

if (process.argv[2] === "check") checkPrograms(process.argv.slice(3));
else brand();
