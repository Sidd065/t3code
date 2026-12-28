import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { ToastAndroid } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import { pairEnvironment } from "../state/use-remote-environment-registry";

const PAIRING_PATH = /^\/*pair\/*\?/;
/** Links that are asked about or used up. A link works once, a second tap would only fail. */
const taken = new Set<string>();

function addressOf(pairingUrl: string): string | null {
  try {
    return new URL(resolveRemotePairingTarget({ pairingUrl }).httpBaseUrl).origin;
  } catch {
    return null;
  }
}

async function connect(pairingUrl: string, address: string) {
  ToastAndroid.show(`Connecting to ${address}`, ToastAndroid.LONG);
  const outcome = await pairEnvironment(pairingUrl);
  if (outcome.ok) return ToastAndroid.show("Connected", ToastAndroid.SHORT);
  taken.delete(pairingUrl);
  if (outcome.error !== null) Dialog.alert("Could not connect", outcome.error);
}

/**
 * Takes the link that `t3 pair` prints for the app. T3 Code's phone app only scans it, because any
 * page can open one. Here the owner confirms the address first, as in the desktop app.
 */
export function takePairingLink(path: string): boolean {
  if (!PAIRING_PATH.test(path)) return false;
  const pairingUrl = new URLSearchParams(path.slice(path.indexOf("?"))).get("pairingUrl") ?? "";
  if (taken.has(pairingUrl)) return true;
  const address = addressOf(pairingUrl);
  if (address === null) {
    Dialog.alert("This link is not complete", "Make a new one with “t3 pair” on the machine.");
    return true;
  }
  taken.add(pairingUrl);
  Dialog.confirm({
    title: `Connect to ${address}?`,
    message:
      "Continue only with a link that you made yourself, on that machine. Accounts that you add go to every connected machine.",
    confirmText: "Connect",
    onConfirm: () => void connect(pairingUrl, address),
    onCancel: () => taken.delete(pairingUrl),
  });
  return true;
}
