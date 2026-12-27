/** The files in which Claude Code and Codex keep conversations, and who had each of them. */
import * as NodeZlib from "node:zlib";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

export type HistoryDriver = "claudeAgent" | "codex";

export interface TranscriptFile {
  readonly driver: HistoryDriver;
  /** The agent's own id of the conversation. */
  readonly nativeId: string;
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number;
}

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const LAYOUTS = {
  claudeAgent: { folder: "projects", depth: 1, name: new RegExp(`^(${ID})\\.jsonl$`, "i") },
  codex: {
    folder: "sessions",
    depth: 3,
    // A conversation that was rewound goes on in a new file, which has a second id of its own.
    name: new RegExp(`^rollout-.*?-(${ID})(?:_${ID})?\\.jsonl(?:\\.zst)?$`, "i"),
  },
} as const;

/** Enough for a record's own fields. The texts in between are not read. */
const END_BYTES = 64 * 1024;

/** The present file of every conversation below an agent's home folder. */
export const listTranscripts = Effect.fn("transcriptFiles.list")(function* (
  driver: HistoryDriver,
  homePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { folder, depth, name } = LAYOUTS[driver];
  let paths: ReadonlyArray<string> = [path.join(homePath, folder)];
  for (let level = 0; level <= depth; level += 1) {
    const below = yield* Effect.forEach(paths, (parent) =>
      fs.readDirectory(parent).pipe(
        Effect.map((names) => names.map((entry) => path.join(parent, entry))),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      ),
    );
    paths = below.flat();
  }
  const newest = new Map<string, TranscriptFile>();
  for (const filePath of paths) {
    const nativeId = name.exec(path.basename(filePath))?.[1]?.toLowerCase();
    if (nativeId === undefined) continue;
    const info = Option.getOrUndefined(yield* Effect.option(fs.stat(filePath)));
    if (info?.type !== "File") continue;
    const mtimeMs = Option.match(info.mtime, { onNone: () => 0, onSome: (at) => at.getTime() });
    const known = newest.get(nativeId);
    if (known !== undefined && known.mtimeMs > mtimeMs) continue;
    newest.set(nativeId, { driver, nativeId, filePath, size: Number(info.size), mtimeMs });
  }
  return [...newest.values()];
});

const readStart = Effect.fnUntraced(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!filePath.endsWith(".zst")) {
    return yield* fs
      .stream(filePath, { bytesToRead: END_BYTES })
      .pipe(Stream.decodeText(), Stream.mkString);
  }
  let left = END_BYTES;
  return yield* fs.stream(filePath).pipe(
    NodeStream.pipeThroughSimple(() => NodeZlib.createZstdDecompress()),
    Stream.takeUntil((chunk) => (left -= chunk.byteLength) <= 0),
    Stream.decodeText(),
    Stream.mkString,
  );
});

/**
 * Whether a person had this conversation, in a terminal or in an app. Claude Code and Codex leave
 * script runs out of their own lists too, and T3 Code shows its own conversations anyway.
 */
export const isByPerson = Effect.fn("transcriptFiles.isByPerson")(function* ({
  driver,
  filePath,
  size,
}: TranscriptFile) {
  const start = yield* readStart(filePath);
  if (driver === "codex") {
    return (
      !/"originator":"T3 Code"/.test(start) &&
      !/"source":(?:"exec"|"mcp"|\{"subagent")/i.test(start)
    );
  }
  const fs = yield* FileSystem.FileSystem;
  const end =
    size <= END_BYTES
      ? start
      : yield* fs
          .stream(filePath, { offset: size - END_BYTES })
          .pipe(Stream.decodeText(), Stream.mkString);
  // The last program counts: a copy of a conversation starts with the records of the original.
  const program = [...`${start}\n${end}`.matchAll(/"entrypoint":"([^"\\]+)"/g)].at(-1)?.[1] ?? "";
  return program !== "t3-code" && !program.startsWith("sdk-");
});
