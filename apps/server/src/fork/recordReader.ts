/**
 * Reads a JSON record with the same answers as T3 Code's reader, but parses it at once. That one
 * takes a record apart piece by piece, which works for any size and needs minutes for a
 * conversation of a few gigabytes.
 */
import { createTranscriptJsonReader } from "../project/AgentSessionJson.ts";

type CreateReader = typeof createTranscriptJsonReader;
type JsonPath = Parameters<Parameters<CreateReader>[1]>[0];

/** The text of a larger record would need too much memory, so that one is taken apart after all. */
const LARGEST_LENGTH = 64 * 1024 * 1024;
/** What T3 Code's reader counts for each value or name, besides its text. */
const BYTES_EACH = 64;

export const createRecordReader: CreateReader = (reserve, selectPath, options) => {
  let parts: Array<string> = [];
  let length = 0;
  let forLarge: ReturnType<CreateReader> | undefined;

  const select = (value: unknown, path: JsonPath): unknown => {
    reserve(BYTES_EACH + (typeof value === "string" ? value.length * 2 : 0));
    if (typeof value !== "object" || value === null) return value;
    if (Array.isArray(value)) {
      return value.flatMap((item, index) => {
        const itemPath = [...path, index];
        return selectPath(itemPath) ? [select(item, itemPath)] : [];
      });
    }
    return Object.fromEntries(
      Object.entries(value).flatMap(([name, item]) => {
        const itemPath = [...path, name];
        if (!selectPath(itemPath)) return [];
        reserve(BYTES_EACH + name.length * 2);
        return [[name, select(item, itemPath)]];
      }),
    );
  };

  return {
    write: (chunk) => {
      if (forLarge !== undefined) return forLarge.write(chunk);
      parts.push(chunk);
      length += chunk.length;
      if (length <= LARGEST_LENGTH) return;
      forLarge = createTranscriptJsonReader(reserve, selectPath, options);
      for (const part of parts) forLarge.write(part);
      parts = [];
    },
    finish: () => {
      if (forLarge !== undefined) return forLarge.finish();
      let record: unknown;
      try {
        record = JSON.parse(parts.join(""));
      } catch {
        return undefined;
      }
      return typeof record === "object" && record !== null && selectPath([])
        ? select(record, [])
        : undefined;
    },
  };
};
