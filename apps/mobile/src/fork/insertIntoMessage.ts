import {
  captureComposerDraftInsertion,
  getComposerDraftSnapshot,
  insertComposerDraftText,
} from "../state/use-composer-drafts";

/** Puts text where the cursor was in a message, on a line of its own unless the message is empty. */
export function insertIntoMessage(draftKey: string, text: string) {
  const isFirst = getComposerDraftSnapshot(draftKey).text.trim() === "";
  insertComposerDraftText(
    draftKey,
    isFirst ? text : `\n${text}`,
    captureComposerDraftInsertion(draftKey),
  );
}
