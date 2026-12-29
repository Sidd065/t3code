/** The files in which Claude Code and Codex keep conversations, and who had each of them. */
import * as NodeZlib from "node:zlib";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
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
const LAST_ID = new RegExp(`(${ID})\\.jsonl(?:\\.zst)?$`, "i");
const CODEX_BASE = new RegExp(`"history_base":\\{"thread_id":"(${ID})"`, "i");

/** Enough for a record's own fields. The texts in between are not read. */
const END_BYTES = 64 * 1024;

const listFiles = Effect.fnUntraced(function* (driver: HistoryDriver, homePath: string) {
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
  const files: Array<TranscriptFile> = [];
  for (const filePath of paths) {
    const nativeId = name.exec(path.basename(filePath))?.[1]?.toLowerCase();
    if (nativeId === undefined) continue;
    const info = Option.getOrUndefined(yield* Effect.option(fs.stat(filePath)));
    if (info?.type !== "File") continue;
    const mtimeMs = Option.match(info.mtime, { onNone: () => 0, onSome: (at) => at.getTime() });
    files.push({ driver, nativeId, filePath, size: Number(info.size), mtimeMs });
  }
  return files;
});

function newestOfEach(files: ReadonlyArray<TranscriptFile>) {
  const newest = new Map<string, TranscriptFile>();
  for (const file of files) {
    if ((newest.get(file.nativeId)?.mtimeMs ?? 0) > file.mtimeMs) continue;
    newest.set(file.nativeId, file);
  }
  return [...newest.values()];
}

/** The present file of every conversation below an agent's home folder. */
export const listTranscripts = Effect.fn("transcriptFiles.list")(function* (
  driver: HistoryDriver,
  homePath: string,
) {
  return newestOfEach(yield* listFiles(driver, homePath));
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
 * All files that Codex needs for these conversations. One that was rewound builds on its older file,
 * and a fork on a file of the original. Leaves out what Codex would refuse to open: a conversation
 * that began with another provider than OpenAI, and one without its older file.
 */
export const listCodexParts = Effect.fn("transcriptFiles.listCodexParts")(function* (
  homePath: string,
  nativeIds: ReadonlySet<string>,
) {
  const files = yield* listFiles("codex", homePath);
  const byLastId = new Map(
    files.map((file) => [LAST_ID.exec(file.filePath)?.[1]?.toLowerCase(), file]),
  );
  const chains = new Map<string, ReadonlySet<TranscriptFile>>();
  for (const newest of newestOfEach(files)) {
    if (!nativeIds.has(newest.nativeId)) continue;
    let start = yield* readStart(newest.filePath);
    if (!start.includes('"model_provider":"openai"')) continue;
    const chain = new Set([newest]);
    let base = CODEX_BASE.exec(start)?.[1]?.toLowerCase();
    while (base !== undefined) {
      const older = byLastId.get(base);
      if (older === undefined || chain.has(older)) break;
      chain.add(older);
      start = yield* readStart(older.filePath);
      base = CODEX_BASE.exec(start)?.[1]?.toLowerCase();
    }
    if (base === undefined) chains.set(newest.nativeId, chain);
  }
  const parts = new Set([...chains.values()].flatMap((chain) => [...chain]));
  return [...parts].map((file) => ({ ...file, isOwn: chains.has(file.nativeId) }));
});

const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ uuid: Schema.String, timestamp: Schema.String })),
);

/** When Claude wrote an entry. Null when it cannot go back there, because it compacted what came before. */
export const whenClaudeWrote = Effect.fn("transcriptFiles.whenClaudeWrote")(function* (
  filePath: string,
  uuid: string,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stream(filePath, { chunkSize: 1024 * 1024 }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runFold(
      (): string | null => null,
      (at, line) => {
        const entry = line.includes(uuid) ? Option.getOrUndefined(decodeEntry(line)) : undefined;
        if (entry?.uuid === uuid) return entry.timestamp;
        return line.includes('"subtype":"compact_boundary"') ? null : at;
      },
    ),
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
