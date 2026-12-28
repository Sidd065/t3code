import { useAtomValue } from "@effect/atom-react";
import { uploadProgressText, uploadTitle } from "@t3tools/client-runtime/fork/files";
import * as Atom from "effect/reactivity/Atom";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { type ReactNode, useContext, useEffect, useState } from "react";
import { useWindowDimensions, View, type ViewStyle } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BottomSheetContext } from "../components/ui/BottomSheetContext";
import { Toast } from "../components/ui/Toast";
import { appAtomRegistry } from "../state/atom-registry";
import { busyNoticesAtom, dismissFileNotice, fileActions, fileNoticesAtom } from "./fileActions";
import { routeOnTopAtom } from "./notifications";

const SHOWN_AFTER_MS = 400;
/** Below the bar of a page. */
const BAR_HEIGHT = 64;
/** Wider ones show the chat beside the files. */
const PHONE_WIDTH = 600;
const FILE_PAGES = new Set(["ThreadFiles", "ThreadFile", "NewTaskFiles", "NewTaskFile"]);

/** A sheet has a window of its own on top of the app's, so it shows the notices itself. */
const openSheetsAtom = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("fork:file-sheets"));
/** Uploads whose notice was swiped away. */
const hiddenUploadsAtom = Atom.make<ReadonlySet<number>>(new Set<number>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:hidden-uploads"),
);
const hideUpload = (id: number) =>
  appAtomRegistry.update(hiddenUploadsAtom, (before) => new Set(before).add(id));

/** Most of it is over before anybody could read that it takes a while. */
function AfterAWhile({ children }: { readonly children: ReactNode }) {
  const [isShown, setIsShown] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for a timer
  useEffect(() => {
    const timer = setTimeout(setIsShown, SHOWN_AFTER_MS, true);
    return () => clearTimeout(timer);
  }, []);
  return isShown ? children : null;
}

/** With a dark screen, Android would soon stop the upload. */
function ScreenStaysOn() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the screen on while this is mounted
  useEffect(() => {
    const tag = "fork:uploads";
    const isOn = activateKeepAwakeAsync(tag);
    isOn.catch(() => undefined);
    return () => void isOn.then(() => deactivateKeepAwake(tag)).catch(() => undefined);
  }, []);
  return null;
}

/** What the app does with files, and what became of it. */
function Notices({ place }: { readonly place: Pick<ViewStyle, "top" | "bottom"> }) {
  const uploads = useAtomValue(fileActions.uploadsAtom);
  const hidden = useAtomValue(hiddenUploadsAtom);
  const busy = useAtomValue(busyNoticesAtom);
  const notices = useAtomValue(fileNoticesAtom);
  if (uploads.length + busy.length + notices.length === 0) return null;
  return (
    <View pointerEvents="box-none" className="absolute inset-x-3 z-50 gap-2" style={place}>
      {uploads
        .filter(({ id }) => !hidden.has(id))
        .map((upload) => (
          <AfterAWhile key={`upload:${upload.id}`}>
            <Toast
              busy
              message={uploadTitle(upload.paths, upload)}
              description={`${uploadProgressText(upload.progress)}\nKeep the app open.`}
              action={{ label: "Cancel", onPress: () => fileActions.stopUpload(upload.id) }}
              dismissMode="swipe"
              onDismiss={() => hideUpload(upload.id)}
            />
          </AfterAWhile>
        ))}
      {busy.map(({ id, title, stop }) => (
        <AfterAWhile key={`busy:${id}`}>
          <Toast
            busy
            message={title}
            {...(stop === undefined ? {} : { action: { label: "Cancel", onPress: stop } })}
          />
        </AfterAWhile>
      ))}
      {notices.map(({ id, title, detail, isError, undo }) => {
        const dismiss = () => dismissFileNotice(id);
        return (
          <Toast
            key={id}
            message={title}
            {...(detail === null ? {} : { description: detail })}
            {...(undo === undefined
              ? {}
              : {
                  action: {
                    label: "Undo",
                    onPress: () => {
                      dismiss();
                      undo();
                    },
                  },
                })}
            tone={isError ? "danger" : "default"}
            dismissMode={isError ? "button" : "swipe"}
            onDismiss={dismiss}
          />
        );
      })}
    </View>
  );
}

/** The notices on top of every screen. */
export function FileNotices() {
  const isUploading = useAtomValue(fileActions.uploadsAtom).length > 0;
  const isCovered = useAtomValue(openSheetsAtom) > 0;
  const isFilePage = FILE_PAGES.has(useAtomValue(routeOnTopAtom));
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((state) => state.height);
  // At the bottom of a chat is the message field, and somebody may be writing there.
  const place =
    isFilePage && width < PHONE_WIDTH
      ? { bottom: Math.max(insets.bottom, keyboardHeight) + 12 }
      : { top: insets.top + BAR_HEIGHT };
  return (
    <>
      {isUploading ? <ScreenStaysOn /> : null}
      {isCovered ? null : <Notices place={place} />}
    </>
  );
}

/** The same over a file list that is in a sheet. */
export function SheetFileNotices() {
  const isInSheet = useContext(BottomSheetContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the other place while this one shows them
  useEffect(() => {
    if (!isInSheet) return;
    appAtomRegistry.update(openSheetsAtom, (count) => count + 1);
    return () => appAtomRegistry.update(openSheetsAtom, (count) => count - 1);
  }, [isInSheet]);
  return isInSheet ? <Notices place={{ top: 8 }} /> : null;
}
