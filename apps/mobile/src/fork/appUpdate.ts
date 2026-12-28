/**
 * The app's updates are the releases of this repository, which hold the servers too. T3 Code's
 * notice offers them, and the native module `fork-updates` hands the file to Android.
 */
import {
  CLI_RELEASE_CHECKSUMS_FILE,
  CLI_RELEASES_PAGE_URL,
  cliReleaseAssetUrl,
  parseChecksums,
} from "@t3tools/shared/cliRelease";
import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule } from "expo";
import { nativeApplicationVersion } from "expo-application";
import { Directory, DownloadTask, type DownloadTaskOptions, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { findEnvironmentUpdate } from "../features/settings/environment-maintenance";
import { subscribeAppActive } from "../lib/appState";
import { whenLaunchSettled } from "../lib/launchSettled";
import { appAtomRegistry } from "../state/atom-registry";

const CHECK_AGAIN_MS = 5 * 60_000;

interface ForkUpdates {
  /** Android ends this app once it installs the file, so all it answers is why it did not. */
  readonly install: (uri: string, sha256: string) => Promise<string>;
  readonly stop: () => void;
}

/** Null on iOS, and in a development build, which is another app for Android. */
const native =
  Platform.OS === "android" && !__DEV__
    ? requireOptionalNativeModule<ForkUpdates>("ForkUpdates")
    : null;

export interface AppUpdate {
  readonly version: string;
  readonly step:
    | { readonly kind: "downloading"; readonly percent: number }
    | { readonly kind: "installing" }
    | { readonly kind: "stopped"; readonly reason: string };
}

/** The update that the owner started. */
export const appUpdateAtom = Atom.make<AppUpdate | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:app-update"),
);

export const releaseNotesUrl = (version: string) => `${CLI_RELEASES_PAGE_URL}/tag/v${version}`;

const updatesFolder = () => new Directory(Paths.cache, "updates");

/** A download that broke off goes on where it was, also after the app was closed. */
async function download(version: string, options: DownloadTaskOptions & { signal: AbortSignal }) {
  const name = `agent-companion-${version}.apk`;
  const { signal } = options;
  const response = await fetch(cliReleaseAssetUrl(version, CLI_RELEASE_CHECKSUMS_FILE), { signal });
  const sha256 = response.ok ? parseChecksums(await response.text()).get(name) : undefined;
  if (sha256 === undefined) throw new Error("this release has no app for the phone.");
  const folder = updatesFolder();
  folder.create({ intermediates: true, idempotent: true });
  const file = new File(folder, `${sha256}.apk`);
  if (!file.exists) {
    const part = new File(folder, `${sha256}.part`);
    const url = cliReleaseAssetUrl(version, name);
    // One byte less, because a server refuses to send what comes after a complete file.
    const done = part.exists ? (part.size ?? 0) - 1 : 0;
    if (done <= 0) {
      await new DownloadTask(url, part, options).downloadAsync();
    } else {
      const saved = { url, fileUri: part.uri, isDirectory: false, resumeData: String(done) };
      await DownloadTask.fromSavable(saved, options).resumeAsync();
    }
    await part.move(file);
  }
  return { uri: file.uri, sha256 };
}

/** Expo puts words of its own in front of the reason. */
const reasonOf = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause))
    .split(/Caused by: |download a file: /)
    .at(-1);

let running = new AbortController();

async function installUpdate({ install }: ForkUpdates, version: string) {
  running.abort();
  const { signal } = (running = new AbortController());
  const show = (step: AppUpdate["step"]) => {
    if (!signal.aborted) appAtomRegistry.set(appUpdateAtom, { version, step });
  };
  let percent = 0;
  show({ kind: "downloading", percent });
  try {
    const { uri, sha256 } = await download(version, {
      signal,
      onProgress: ({ bytesWritten, totalBytes }) => {
        const next = Math.floor((bytesWritten / totalBytes) * 100);
        if (next === percent) return;
        percent = next;
        show({ kind: "downloading", percent });
      },
    });
    if (signal.aborted) return;
    show({ kind: "installing" });
    show({ kind: "stopped", reason: await install(uri, sha256) });
  } catch (cause) {
    show({ kind: "stopped", reason: `The download stopped: ${reasonOf(cause)}` });
  }
}

export function stopUpdate() {
  running.abort();
  native?.stop();
  appAtomRegistry.set(appUpdateAtom, null);
}

/** Looks for a newer release when the app starts and when it comes back. */
function startChecks(onAnswer: (version: string | null) => void) {
  let checkedAt = 0;
  const check = async () => {
    if (Date.now() - checkedAt < CHECK_AGAIN_MS) return;
    checkedAt = Date.now();
    try {
      const { signal } = new AbortController();
      const version = await findEnvironmentUpdate(nativeApplicationVersion ?? "", signal);
      const folder = updatesFolder();
      if (version === null && folder.exists) folder.delete();
      onAnswer(version);
    } catch {
      checkedAt = 0;
    }
  };
  const checkAfterLaunch = () => void whenLaunchSettled().then(check);
  checkAfterLaunch();
  return subscribeAppActive(checkAfterLaunch);
}

/** Null where a store has the updates. */
export const appUpdates =
  native === null
    ? null
    : { startChecks, install: (version: string) => void installUpdate(native, version) };
