/** What was attached to messages in agentc, copied to where this app keeps such files. */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  attachmentFileExtension,
  createDeterministicAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";
import type { AgentcFile, AgentcMessage } from "./agentcThreads.ts";

const decodeAttachment = Schema.decodeUnknownEffect(ChatAttachment);

export const make = Effect.fn("agentcFiles.make")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const folder = path.join(stateDir, "attachments");

  const copy = Effect.fnUntraced(function* (threadId: ThreadId, file: AgentcFile) {
    const source = path.resolve(folder, file.uri.replace(/^(?:att:|file:\/\/)/, ""));
    // Any other one is a file of the project, which the message only names.
    if (!source.startsWith(`${folder}${path.sep}`)) return [];
    const name = file.name || path.basename(source);
    const isImage = file.mimeType.startsWith("image/");
    // The same id each time, for a server that stops before it is done.
    const id = createDeterministicAttachmentId(threadId, path.basename(source));
    const attachment = yield* decodeAttachment({
      type: isImage ? "image" : "file",
      id: isImage ? id : `${id}-${attachmentFileExtension(name).slice(1)}`,
      name,
      mimeType: file.mimeType || "application/octet-stream",
      sizeBytes: Number((yield* fs.stat(source)).size),
    });
    const target = resolveAttachmentPath({ attachmentsDir, attachment });
    if (target === null) return [];
    yield* fs.copyFile(source, target);
    return [attachment];
  });

  return Effect.fn("agentcFiles.bring")(function* (
    threadId: ThreadId,
    messages: ReadonlyArray<AgentcMessage>,
  ) {
    return yield* Effect.forEach(
      messages,
      ({ files = [], ...message }): Effect.Effect<ImportedHistoryMessage> =>
        files.length === 0
          ? Effect.succeed(message)
          : Effect.forEach(files, (file) =>
              copy(threadId, file).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("fork.agentc-file-not-copied", { threadId, cause }).pipe(
                    Effect.as([]),
                  ),
                ),
              ),
            ).pipe(Effect.map((copied) => ({ ...message, attachments: copied.flat() }))),
    );
  });
});
