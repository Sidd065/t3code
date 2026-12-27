/**
 * The fork's own data, in `fork.sqlite` beside T3 Code's database. T3 Code refuses a database with
 * migrations it does not know, so nothing of the fork goes into its file.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../config.ts";

/** Each entry runs once, in order. Never change one that a release had; add another. */
const MIGRATIONS: ReadonlyArray<string> = [
  `CREATE TABLE document (
    key TEXT PRIMARY KEY NOT NULL,
    json TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE thread_text (
    thread_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    at TEXT NOT NULL UNIQUE,
    PRIMARY KEY (thread_id, kind)
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE push_told (
    device_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    news_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (device_id, thread_id)
  ) STRICT, WITHOUT ROWID`,
];

export class ForkDatabaseNewerError extends Schema.TaggedError<ForkDatabaseNewerError>()(
  "ForkDatabaseNewerError",
  { filename: Schema.String, version: Schema.Int, supported: Schema.Int },
) {
  override get message(): string {
    return `${this.filename} has version ${this.version}, and this program knows ${this.supported}. A newer one wrote it. Use that one, or restore the copy from before the update.`;
  }
}

/** The SQL client of the fork's file. T3 Code's own client keeps the plain `SqlClient` tag. */
export class ForkDatabase extends Context.Service<ForkDatabase, SqlClient.SqlClient>()(
  "t3/fork/ForkDatabase",
) {}

const migrate = Effect.fn("ForkDatabase.migrate")(function* (
  sql: SqlClient.SqlClient,
  filename: string,
) {
  yield* sql`PRAGMA busy_timeout = 5000;`;
  yield* sql`PRAGMA journal_mode = WAL;`;
  yield* sql`PRAGMA synchronous = NORMAL;`;
  const rows = yield* sql<{ readonly user_version: number }>`PRAGMA user_version;`;
  const version = rows[0]?.user_version ?? 0;
  if (version > MIGRATIONS.length) {
    return yield* new ForkDatabaseNewerError({ filename, version, supported: MIGRATIONS.length });
  }
  for (let index = version; index < MIGRATIONS.length; index += 1) {
    yield* sql.withTransaction(
      Effect.andThen(
        sql.unsafe(MIGRATIONS[index]!),
        sql.unsafe(`PRAGMA user_version = ${index + 1};`),
      ),
    );
  }
});

const layerFrom = (filename: string) =>
  Layer.effect(
    ForkDatabase,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate(sql, filename);
      return sql;
    }),
  ).pipe(Layer.provide(NodeSqliteClient.layer({ filename })));

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layerFrom(path.join(stateDir, "fork.sqlite"));
  }),
);

export const layerMemory = layerFrom(":memory:");
