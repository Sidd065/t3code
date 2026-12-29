/** Reads the threads of agentc, the app that this one follows, from its files on this machine. */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";
import { createTranscriptJsonSelector } from "../project/AgentSessionJson.ts";
import { fromGuest } from "./conversationText.ts";
import { createRecordReader } from "./recordReader.ts";

/** Something that was attached to a message, by its address in agentc. */
export interface AgentcFile {
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
}

export interface AgentcMessage extends ImportedHistoryMessage {
  readonly files?: ReadonlyArray<AgentcFile>;
}

export interface AgentcThread {
  readonly id: string;
  readonly driver: "claudeAgent" | "codex" | "pi";
  /** The agent's own id of the conversation, when the same agent goes on with it here. */
  readonly nativeId: string | null;
  /** The entry of Claude's file that the owner went back to. It counts until the next answer. */
  readonly resumeAt: string | null;
  readonly folder: string;
  readonly branch: string | null;
  readonly title: string;
  /** False when the title is only the start of the first message. */
  readonly named: boolean;
  readonly model: string | null;
  readonly effort: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<AgentcMessage>;
  /** What was asked and answered in other ways: side questions of the owner, cards of the agent. */
  readonly questions: ReadonlyArray<ImportedHistoryMessage>;
  readonly note: string;
  /** What was typed or queued and not sent yet. */
  readonly unsent: string;
  readonly pinned: boolean;
  readonly settled: boolean;
  readonly archived: boolean;
}

const OptionalText = Schema.optional(Schema.String);
const Flag = Schema.optional(Schema.Boolean);

/** Only these fields are read. The steps of the agent make up nearly all of a file. */
const SavedThread = Schema.Struct({
  meta: Schema.Struct({
    id: Schema.String,
    agent: OptionalText,
    cwd: Schema.String,
    branch: OptionalText,
    title: Schema.String,
    titleAuto: Flag,
    titleLocked: Flag,
    createdAt: Schema.Number,
    updatedAt: Schema.Number,
    wantModel: OptionalText,
    wantThought: OptionalText,
    codexThreadId: OptionalText,
    resumeAt: OptionalText,
    note: OptionalText,
    draft: OptionalText,
    pinned: Flag,
    settled: Flag,
    archived: Flag,
    asides: Schema.optional(
      Schema.Array(
        Schema.Struct({
          question: Schema.String,
          answer: OptionalText,
          ts: Schema.Number,
          doneTs: Schema.optional(Schema.Number),
        }),
      ),
    ),
    queue: Schema.optional(
      Schema.Array(
        Schema.Struct({
          blocks: Schema.NullOr(Schema.Array(Schema.Struct({ text: OptionalText }))),
        }),
      ),
    ),
  }),
  items: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        ts: Schema.Number,
        text: OptionalText,
        state: OptionalText,
        from: OptionalText,
        blocks: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({ uri: OptionalText, name: OptionalText, mime: OptionalText }),
            ),
          ),
        ),
        perm: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
});
type SavedThread = typeof SavedThread.Type;
const selectSaved = createTranscriptJsonSelector(SavedThread);
const decodeSaved = Schema.decodeUnknownEffect(SavedThread);

/** A card with questions of the agent, or with its plan. */
const Card = Schema.Struct({
  chosen: OptionalText,
  input: Schema.Struct({
    plan: OptionalText,
    questions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          question: Schema.String,
          options: Schema.Array(Schema.Struct({ label: Schema.String, description: OptionalText })),
        }),
      ),
    ),
  }),
  answer: Schema.optional(
    Schema.Struct({
      answers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      message: OptionalText,
    }),
  ),
});
const decodeCard = Schema.decodeUnknownOption(Card);

const decodeProjects = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ path: Schema.String }))),
);

const OwnServer = Schema.Struct({ slug: Schema.String, model: OptionalText });
const decodeSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ codexEndpoints: Schema.optional(Schema.NullOr(Schema.Array(OwnServer))) }),
  ),
);

const iso = (epochMillis: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMillis));

function messagesOf(items: SavedThread["items"]): ReadonlyArray<AgentcMessage> {
  const said = (items ?? []).filter(
    ({ kind, text, state }) =>
      (kind === "user" || kind === "agent") && state !== "queued" && text?.trim(),
  );
  return said.flatMap(({ kind, ts, text = "", state, from, blocks }, index) => {
    // A message that did not arrive was often sent once more, sometimes without its files.
    const again =
      state === "failed" &&
      said
        .slice(index + 1)
        .some(
          (later) =>
            later.kind === kind &&
            later.text === text &&
            (later.blocks?.length ?? 0) >= (blocks?.length ?? 0),
        );
    if (again) return [];
    return {
      role: kind === "user" ? "user" : "assistant",
      text: from ? fromGuest(from, text) : text,
      createdAt: iso(ts),
      files: (blocks ?? []).flatMap(({ uri, name = "", mime = "" }) =>
        uri ? [{ uri, name, mimeType: mime }] : [],
      ),
    } as const;
  });
}

const sideQuestionsOf = ({ asides = [] }: SavedThread["meta"]) =>
  asides.flatMap(({ question, answer, ts, doneTs }): ReadonlyArray<ImportedHistoryMessage> => [
    { role: "user", text: `Side question: ${question}`, createdAt: iso(ts) },
    ...(answer?.trim()
      ? [{ role: "assistant", text: answer, createdAt: iso(doneTs ?? ts + 1) } as const]
      : []),
  ]);

const cardsIn = (items: SavedThread["items"]) =>
  (items ?? []).flatMap(({ ts, perm }): ReadonlyArray<ImportedHistoryMessage> => {
    const card = Option.getOrNull(decodeCard(perm));
    if (card === null) return [];
    const { chosen, input, answer: { answers = {}, message = "" } = {} } = card;
    const asked = (input.questions ?? []).flatMap(({ question, options }) => {
      const choices = options.map(({ label, description = "" }) => `- **${label}** ${description}`);
      return [`${question}\n\n${choices.join("\n")}`, answers[question] ?? message];
    });
    // A question that was skipped decided nothing.
    const said = input.plan ? [input.plan, message] : chosen === "answer" ? asked : [];
    return said.flatMap((text, index) => {
      const role = index % 2 === 0 ? "assistant" : "user";
      return text.trim() ? [{ role, text: text.trim(), createdAt: iso(ts + index) }] : [];
    });
  });

function whoGoesOn({ id, agent = "", wantModel = "", codexThreadId }: SavedThread["meta"]) {
  if (agent.startsWith("claude")) return { driver: "claudeAgent", nativeId: id } as const;
  if (agent !== "codex") return null;
  // Codex keeps what ran on the ChatGPT account. Pi has the other providers.
  if (!wantModel.startsWith("gpt-")) return { driver: "pi", nativeId: null } as const;
  return { driver: "codex", nativeId: codexThreadId === "-" ? null : codexThreadId || id } as const;
}

/** Null for an agent that has no place here. */
function threadOf({ meta, items }: SavedThread): AgentcThread | null {
  const agent = whoGoesOn(meta);
  if (agent === null) return null;
  const queued = (meta.queue ?? []).map(({ blocks }) =>
    (blocks ?? []).map(({ text = "" }) => text).join("\n"),
  );
  return {
    ...agent,
    id: meta.id,
    resumeAt: meta.resumeAt || null,
    folder: meta.cwd,
    branch: meta.branch || null,
    title: meta.title.trim(),
    // A person's own title sets `titleLocked` and leaves an older `titleAuto` as it is.
    named: (meta.titleLocked === true || meta.titleAuto !== true) && meta.title.trim() !== "",
    model: meta.wantModel || null,
    effort: meta.wantThought || null,
    createdAt: iso(meta.createdAt),
    updatedAt: iso(meta.updatedAt),
    messages: messagesOf(items),
    questions: [...sideQuestionsOf(meta), ...cardsIn(items)],
    note: meta.note?.trim() ?? "",
    unsent: [...queued, meta.draft ?? ""]
      .map((text) => text.trim())
      .filter(Boolean)
      .join("\n\n"),
    pinned: meta.pinned === true,
    settled: meta.settled === true,
    archived: meta.archived === true,
  };
}

export const readThread = Effect.fn("agentcThreads.readThread")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const reader = createRecordReader(() => {}, selectSaved, { maxDepth: Infinity });
  yield* fs.stream(filePath, { chunkSize: 1024 * 1024 }).pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => Effect.sync(() => reader.write(text))),
  );
  return threadOf(yield* decodeSaved(reader.finish()));
});

export const listThreadFiles = Effect.fn("agentcThreads.listThreadFiles")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(stateDir, "sessions");
  const names = yield* fs
    .readDirectory(folder)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  return names.filter((name) => name.endsWith(".json")).map((name) => path.join(folder, name));
});

const readOr = Effect.fnUntraced(function* (empty: string, folder: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const filePath = (yield* Path.Path).join(folder, name);
  return (yield* fs.exists(filePath)) ? yield* fs.readFileString(filePath) : empty;
});

/** The folders that agentc had as projects. */
export const readProjects = Effect.fn("agentcThreads.readProjects")(function* (stateDir: string) {
  const projects = yield* readOr("[]", stateDir, "projects.json").pipe(
    Effect.flatMap(decodeProjects),
  );
  return projects.map((project) => project.path);
});

/** What Pi calls the models of own servers. It takes the server's name for one, agentc had its own. */
export const readOwnModels = Effect.fn("agentcThreads.readOwnModels")(function* (
  settingsDir: string,
) {
  const { codexEndpoints } = yield* readOr("{}", settingsDir, "config.json").pipe(
    Effect.flatMap(decodeSettings),
  );
  return new Map(
    (codexEndpoints ?? []).flatMap(({ slug, model }) =>
      model ? [[slug, `${slug.split("/")[0]}/${model}`]] : [],
    ),
  );
});
