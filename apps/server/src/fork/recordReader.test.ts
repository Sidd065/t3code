import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  createTranscriptJsonReader,
  createTranscriptJsonSelector,
} from "../project/AgentSessionJson.ts";
import { createRecordReader } from "./recordReader.ts";

const selectPath = createTranscriptJsonSelector(
  Schema.Struct({
    id: Schema.String,
    message: Schema.Struct({
      content: Schema.Union([
        Schema.String,
        Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
      ]),
    }),
    whole: Schema.Unknown,
  }),
);

const read = (createReader: typeof createTranscriptJsonReader, record: string) => {
  const reader = createReader(() => {}, selectPath);
  for (let at = 0; at < record.length; at += 7) reader.write(record.slice(at, at + 7));
  return reader.finish();
};

it.each([
  String.raw`{"id":"a","message":{"content":"two\nlines, \u00e9 and \ud83d\ude00"},"left":{"id":[1,{"a":null}]}}`,
  `{"id":"a","message":{"content":[{"type":"text","text":"hi","more":[[{}]]},{"type":"tool_result","content":"long"},"loose"]}}`,
  `{"whole":{"x":[1,-2.5e3,true,null,{"y":""}]},"id":"a","id":"b"}`,
  `[{"id":"a"}]`,
  `{"id":"a"`,
  `{"id":"a"} {"id":"b"}`,
  `"a"`,
  ``,
])("reads a record as the reader of T3 Code does: %s", (record) => {
  expect(read(createRecordReader, record)).toEqual(read(createTranscriptJsonReader, record));
});
