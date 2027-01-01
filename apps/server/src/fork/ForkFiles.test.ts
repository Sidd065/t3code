import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FORK_UPLOAD_PATH } from "@t3tools/contracts/fork/files";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ForkDatabase from "./ForkDatabase.ts";
import * as ForkFiles from "./ForkFiles.ts";
import * as ForkHttp from "./ForkHttp.ts";
import * as ForkUploads from "./ForkUploads.ts";

/** A home folder that is a project, as after the first start on a machine with old conversations. */
const machine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fork-files-" }));
  const layerKnownWorkspaces = Layer.succeed(
    KnownWorkspaces.KnownWorkspaces,
    KnownWorkspaces.KnownWorkspaces.of({
      contains: (folder) => Effect.succeed(folder === cwd),
      assertContains: (folder) =>
        folder === cwd
          ? Effect.void
          : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd: folder })),
    }),
  );
  const testScope = yield* Effect.scope;
  const layerServer = Layer.suspend(() =>
    HttpRouter.serve(ForkHttp.layer, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(ForkUploads.layer),
      Layer.provideMerge(ForkFiles.layer),
      Layer.provide(layerKnownWorkspaces),
      Layer.provide(WorkspaceEntries.layer),
      Layer.provide(WorkspacePaths.layer),
      Layer.provideMerge(ProjectStore.layer),
      Layer.provide(SqlitePersistence.layerMemory),
      Layer.provide(ForkDatabase.layer),
      Layer.provide(ServerConfig.layerTest(cwd, path.join(cwd, ".t3"))),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(NodeServices.layer),
    ),
  );
  const startServer = Effect.gen(function* () {
    const scope = yield* Scope.fork(testScope);
    const services = yield* Layer.buildWithScope(layerServer, scope);
    return {
      files: Context.get(services, ForkFiles.ForkFiles),
      uploads: Context.get(services, ForkUploads.ForkUploads),
      http: Context.get(services, HttpClient.HttpClient),
      projects: Context.get(services, ProjectStore.ProjectStoreV2),
      stop: Scope.close(scope, Exit.void),
    };
  });
  /** The trash is found through the account that the server runs as. */
  const asOwner = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.provideService(HostProcess.HomeDirectory, cwd),
      Effect.provideService(HostProcess.Environment, {}),
    );
  const at = (name: string) => path.join(cwd, name);
  return {
    ...(yield* startServer),
    /** The server of this machine again, after `stop`. */
    startServer,
    cwd,
    asOwner,
    remove: (name: string) => fs.remove(at(name), { recursive: true }),
    save: Effect.fnUntraced(function* (name: string, text: string) {
      yield* fs.makeDirectory(path.dirname(at(name)), { recursive: true });
      yield* fs.writeFileString(at(name), text);
    }),
    read: (name: string) => Effect.option(fs.readFileString(at(name))),
    names: (name = "") =>
      Effect.map(fs.readDirectory(at(name)), (all) =>
        all.filter((entry) => !entry.startsWith(".")).sort(),
      ),
    link: (to: string, name: string) => fs.symlink(to, at(name)),
    mode: (name: string, set?: number) =>
      set === undefined
        ? Effect.map(fs.stat(at(name)), ({ mode }) => mode & 0o777)
        : Effect.as(fs.chmod(at(name), set), set),
  };
});

const TRASH = ".local/share/Trash";
const bytes = (text: string) => new TextEncoder().encode(text);
const refusal = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(effect), ({ message }) => message);
const onMachine = <A, E>(
  test: (it: Effect.Success<typeof machine>) => Effect.Effect<A, E, Scope.Scope>,
) => Effect.flatMap(machine, test).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("deletes into the trash of the machine and brings back from there", () =>
  onMachine(({ cwd, asOwner, files, save, read, names }) =>
    Effect.gen(function* () {
      yield* save("docs/my plan.md", "first");
      yield* save("docs/old/a.txt", "a");
      const paths = ["docs/my plan.md", "docs/old", "docs/old/a.txt", "none"];
      const deleted = yield* asOwner(files.remove({ cwd, paths }));
      expect(deleted).toMatchObject({
        withoutTrash: [],
        failed: [{ path: "none", message: "“none” is not there any more." }],
      });
      expect(yield* names("docs")).toEqual([]);
      expect(yield* read(`${TRASH}/files/my plan.md`)).toEqual(Option.some("first"));
      expect(Option.getOrThrow(yield* read(`${TRASH}/info/my plan.md.trashinfo`))).toMatch(
        new RegExp(
          `^\\[Trash Info\\]\nPath=${cwd}/docs/my%20plan\\.md\nDeletionDate=19[\\dT:-]+\n$`,
        ),
      );

      // Another one of that name finds a place in the trash too.
      yield* save("docs/my plan.md", "second");
      const later = yield* asOwner(files.remove({ cwd, paths: ["docs/my plan.md"] }));
      yield* save("docs/my plan.md", "third");
      expect(yield* files.restore(deleted.ids)).toEqual({
        paths: [`${cwd}/docs/my plan (2).md`, `${cwd}/docs/old`],
        failed: [],
      });
      // Another device can be late with the same wish.
      expect(yield* files.restore(deleted.ids)).toEqual({ paths: [], failed: [] });
      expect(yield* names("docs")).toEqual(["my plan (2).md", "my plan.md", "old"]);
      expect(yield* read("docs/my plan (2).md")).toEqual(Option.some("first"));
      expect(yield* read("docs/old/a.txt")).toEqual(Option.some("a"));
      expect(yield* names(`${TRASH}/info`)).toEqual(["my plan.2.md.trashinfo"]);
      // By now its folder is gone too.
      yield* asOwner(files.remove({ cwd, paths: ["docs"] }));
      yield* files.restore(later.ids);
      expect(yield* read("docs/my plan.md")).toEqual(Option.some("second"));
      expect(yield* names("docs")).toEqual(["my plan.md"]);
    }),
  ),
);

it.effect("keeps a deleted file for 30 days and leaves the trash of others alone", () =>
  onMachine(({ cwd, asOwner, files, save, read, names }) =>
    Effect.gen(function* () {
      yield* save("a.txt", "a");
      yield* save(`${TRASH}/files/a.txt`, "from a file manager");
      yield* save(`${TRASH}/info/a.2.txt.trashinfo`, "from another one");
      yield* asOwner(files.remove({ cwd, paths: ["a.txt"] }));
      // The disk does not wait for the test clock, so the next look at the list can be days later.
      const dayPasses = Effect.andThen(TestClock.adjust("1 day"), names());
      yield* Effect.repeat(dayPasses, { times: 28 });
      expect(yield* names(`${TRASH}/files`)).toEqual(["a.3.txt", "a.txt"]);
      yield* files.deleted.pipe(
        Stream.filter((all) => all.length === 0),
        Stream.runHead,
        Effect.raceFirst(Effect.repeat(dayPasses, { times: 2_000 })),
      );
      expect(yield* Stream.runHead(files.deleted)).toEqual(Option.some([]));
      expect(yield* names(`${TRASH}/files`)).toEqual(["a.txt"]);
      expect(yield* read(`${TRASH}/files/a.txt`)).toEqual(Option.some("from a file manager"));
      expect(yield* read(`${TRASH}/info/a.2.txt.trashinfo`)).toEqual(
        Option.some("from another one"),
      );
    }),
  ),
);

it.effect("knows its files from others when somebody emptied the trash", () =>
  onMachine(({ cwd, asOwner, files, save, read, names, remove }) =>
    Effect.gen(function* () {
      const deleteNew = Effect.fnUntraced(function* (path: string) {
        yield* save(path, path);
        return (yield* asOwner(files.remove({ cwd, paths: [path] }))).ids;
      });
      const [old = "", older = ""] = [
        ...(yield* deleteNew("old/notes.md")),
        ...(yield* deleteNew("older/plan.md")),
      ];
      yield* remove(`${TRASH}/files`);
      yield* remove(`${TRASH}/info`);
      // These get the same names in there.
      const [notes = "", plan = ""] = [
        ...(yield* deleteNew("new/notes.md")),
        ...(yield* deleteNew("new/plan.md")),
      ];
      yield* files.deleteNow([old]);
      expect(yield* refusal(files.restore([older]))).toBe("“plan.md” is not there any more.");
      expect(yield* files.restore([older])).toEqual({ paths: [], failed: [] });
      expect(yield* names(`${TRASH}/files`)).toEqual(["notes.md", "plan.md"]);

      yield* remove(`${TRASH}/files/plan.md`);
      expect(yield* files.restore([plan, notes])).toEqual({
        paths: [`${cwd}/new/notes.md`],
        failed: [{ path: "plan.md", message: "“plan.md” is not there any more." }],
      });
      expect(yield* read("new/notes.md")).toEqual(Option.some("new/notes.md"));
    }),
  ),
);

it.effect("changes nothing outside of the workspace, of Git, of the app or of a project", () =>
  onMachine(({ cwd, asOwner, files, projects, save, link, names, read }) =>
    Effect.gen(function* () {
      yield* save("shop/src/a.ts", "a");
      yield* save("shop/.git/HEAD", "ref: refs/heads/main");
      yield* save("bare/HEAD", "ref: refs/heads/main");
      yield* save("bare/objects/x", "");
      yield* save("bare/refs/x", "");
      yield* link("/usr", "usr");
      yield* projects.apply({
        aggregateKind: "project",
        aggregateId: ProjectId.make("shop"),
        occurredAt: "2026-12-28T12:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        sequence: 1,
        eventId: EventId.make("shop-created"),
        type: "project.created",
        payload: {
          projectId: ProjectId.make("shop"),
          title: "Web shop",
          workspaceRoot: `${cwd}/shop`,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-12-28T12:00:00.000Z",
          updatedAt: "2026-12-28T12:00:00.000Z",
        },
      });
      const create = (path: string, folder = cwd) =>
        refusal(files.create({ cwd: folder, path, kind: "file" }));
      const move = (path: string, to: string) => refusal(files.move({ cwd, path, to }));
      const remove = (path: string) =>
        Effect.map(
          asOwner(files.remove({ cwd, paths: [path] })),
          ({ failed }) => failed[0]?.message,
        );
      const outside = "This folder does not belong to a project on this machine.";
      const isOwn = (name: string) => `“${name}” belongs to Git or to this app.`;
      const isProject = "The project “Web shop” is in this folder. Remove it from the app first.";

      expect(yield* create("a", "/usr")).toBe(outside);
      expect(yield* create("../a")).toBe(outside);
      expect(yield* create("usr/a")).toBe(outside);
      expect(yield* create("shop/.git/hooks/pre-commit")).toBe(isOwn("shop/.git/hooks/pre-commit"));
      expect(yield* create("bare/hooks/pre-commit")).toBe(isOwn("bare/hooks/pre-commit"));
      expect(yield* remove("shop/.git")).toBe(isOwn("shop/.git"));
      expect(yield* create(".t3/userdata/a")).toBe(isOwn(".t3/userdata/a"));
      expect(yield* move(".t3", "t3")).toBe(isOwn(".t3"));
      expect(yield* remove(".t3/worktrees")).toBe(isOwn(".t3/worktrees"));
      expect(yield* remove(".")).toBe(outside);
      expect(yield* remove("shop")).toBe(isProject);
      expect(yield* move("shop", "store")).toBe(isProject);

      expect(yield* create("shop/src/a.ts")).toBe("“shop/src/a.ts” already exists.");
      expect(yield* create("shop/src/a.ts/b")).toBe(
        "A part of “shop/src/a.ts/b” is a file and not a folder.",
      );
      expect(yield* move("shop/src", "shop/src/b/c")).toBe(
        "“shop/src” cannot be moved into itself.",
      );
      expect(yield* move("shop/src/a.ts", "shop/src")).toBe("“shop/src” already exists.");
      expect(yield* move("shop/src/b.ts", "c.ts")).toBe("“shop/src/b.ts” is not there any more.");
      expect(yield* create("n".repeat(300))).toContain("cannot be used as a name.");
      expect(yield* names()).toEqual(["bare", "shop", "usr"]);

      // A link goes itself, and not where it leads.
      expect(yield* remove("usr")).toBeUndefined();
      expect(yield* names()).toEqual(["bare", "shop"]);
      yield* files.move({ cwd, path: "shop/src/a.ts", to: "shop/lib/deep/b.ts" });
      expect(yield* read("shop/lib/deep/b.ts")).toEqual(Option.some("a"));
    }),
  ),
);

it.effect("goes on with an upload where a broken connection left it", () =>
  onMachine(({ cwd, uploads, http, read, names }) =>
    Effect.gen(function* () {
      const largest = 8 * 1024 * 1024;
      const { uploads: started } = yield* uploads.start({
        cwd,
        files: [
          { path: "in/a.txt", size: 10 },
          { path: "empty", size: 0 },
          { path: "large", size: largest },
        ],
        ifTaken: "ask",
      });
      const [first = "", second = "", third = ""] = started.map(({ id }) => id);
      const answer = Effect.flatMap(({ json, status }: HttpClientResponse.HttpClientResponse) =>
        status === 200 ? json : Effect.succeed(status),
      );
      const state = (id: string) => answer(http.get(FORK_UPLOAD_PATH + id));
      const send = (id: string, offset: number, body: Stream.Stream<Uint8Array, unknown>) =>
        answer(
          http.post(`${FORK_UPLOAD_PATH}${id}?offset=${offset}`, { body: HttpBody.stream(body) }),
        );
      const text = (...pieces: ReadonlyArray<string>) => Stream.fromIterable(pieces.map(bytes));

      expect(yield* send(first, 4, text("late"))).toEqual({ received: 0 });
      const has4 = Effect.repeat(state(first), {
        until: Equal.equals({ received: 4 }),
        times: 1_000,
      });
      const breaks = Stream.fromEffect(Effect.andThen(has4, Effect.fail("connection lost")));
      yield* Effect.flip(send(first, 0, Stream.concat(text("0123"), breaks)));
      expect(yield* state(first)).toEqual({ received: 4 });
      expect(yield* names()).toEqual([]);
      // The client can have missed the last answer, and then starts further back.
      expect(yield* send(first, 2, text("23", "45"))).toEqual({ received: 6 });
      const done = { received: 10, path: "in/a.txt" };
      // The client asks again when the answer takes long.
      const last = uploads.receive(first, 6, text("6789", "too much"));
      expect(yield* Effect.all([last, last, last], { concurrency: 3 })).toEqual([done, done, done]);
      expect(yield* send(first, 6, text("6789"))).toEqual(done);
      expect(yield* read("in/a.txt")).toEqual(Option.some("0123456789"));
      expect(yield* send(second, 0, Stream.empty)).toEqual({ received: 0, path: "empty" });
      expect(yield* send(third, 0, Stream.succeed(new Uint8Array(largest)))).toEqual({
        received: largest,
        path: "large",
      });
      expect(yield* names(".t3/userdata/fork-uploads")).toEqual([]);

      yield* uploads.cancel([first]);
      expect(yield* send(first, 6, text("6789"))).toBe(410);
      expect(yield* read("in/a.txt")).toEqual(Option.some("0123456789"));
    }),
  ),
);

it.effect("continues an upload after a restart, and still knows the last answer", () =>
  onMachine(({ cwd, uploads, stop, startServer, read, names }) =>
    Effect.gen(function* () {
      const files = ["done", "half"].map((path) => ({ path, size: 4 }));
      const started = yield* uploads.start({ cwd, files, ifTaken: "ask" });
      const [done = "", half = ""] = started.uploads.map(({ id }) => id);
      const answer = yield* uploads.receive(done, 0, Stream.succeed(bytes("done")));
      yield* uploads.receive(half, 0, Stream.succeed(bytes("ha")));
      yield* stop;

      const { uploads: later } = yield* startServer;
      expect(yield* later.state(done)).toEqual(answer);
      expect(yield* later.state(half)).toEqual({ received: 2 });
      yield* later.receive(half, 2, Stream.succeed(bytes("lf")));
      expect(yield* read("half")).toEqual(Option.some("half"));
      expect(yield* names(".t3/userdata")).not.toContain("fork-uploads.json");
    }),
  ),
);

it.effect("asks before it replaces a file, and then the old one is in the trash", () =>
  onMachine(({ cwd, asOwner, files, uploads, save, remove, read, mode, names }) =>
    Effect.gen(function* () {
      yield* save("run.sh", "old");
      yield* mode("run.sh", 0o755);
      const upload = Effect.fnUntraced(function* (ifTaken: "ask" | "replace" | "keepBoth") {
        const files = [{ path: "run.sh", size: 3 }];
        const start = asOwner(uploads.start({ cwd, files, ifTaken }));
        const { uploads: started, taken, refused } = yield* start;
        const id = started[0]?.id;
        if (id === undefined) return { taken, refused };
        return yield* asOwner(uploads.receive(id, 0, Stream.succeed(bytes("new"))));
      });
      expect(yield* upload("ask")).toEqual({ taken: ["run.sh"], refused: [] });
      expect(yield* upload("keepBoth")).toEqual({ received: 3, path: "run (2).sh" });
      expect(yield* upload("replace")).toEqual({ received: 3, path: "run.sh" });
      expect(yield* read("run.sh")).toEqual(Option.some("new"));
      expect(yield* mode("run.sh")).toBe(0o755);
      const [old] = Option.getOrThrow(yield* Stream.runHead(files.deleted));
      yield* files.restore([old?.id ?? ""]);
      expect(yield* read("run (3).sh")).toEqual(Option.some("old"));
      // Not known there how to reach the trash.
      const onMac = Effect.provideService(HostProcess.Platform, "darwin");
      const noTrash =
        "The old “run.sh” cannot go to the trash here. Delete it first, or keep both files.";
      expect(yield* onMac(upload("replace"))).toEqual({
        taken: [],
        refused: [{ path: "run.sh", message: noTrash }],
      });
      yield* save(".t3/part", "newer");
      const place = { cwd, path: "run.sh", part: `${cwd}/.t3/part`, ifTaken: "replace" } as const;
      expect(yield* refusal(onMac(files.put(place)))).toBe(noTrash);
      expect(yield* read("run.sh")).toEqual(Option.some("new"));

      // Nobody sends a file first that then has no place.
      yield* save("docs/a.txt", "a");
      yield* mode("docs", 0o500);
      const wanted = ["docs", "docs/b.txt", "docs/a.txt/c", ".git/config", "d.txt"].map((path) => ({
        path,
        size: 1,
      }));
      const start = uploads.start({ cwd, files: wanted, ifTaken: "replace" });
      const { uploads: going, ...others } = yield* asOwner(start);
      expect(going.map(({ path }) => path)).toEqual(["d.txt"]);
      yield* uploads.cancel(going.map(({ id }) => id));
      expect(others).toEqual({
        taken: [],
        refused: [
          { path: "docs", message: "“docs” is a folder, and a file cannot replace it." },
          { path: "docs/b.txt", message: "There is no permission to change “docs/b.txt”." },
          {
            path: "docs/a.txt/c",
            message: "A part of “docs/a.txt/c” is a file and not a folder.",
          },
          { path: ".git/config", message: "“.git/config” belongs to Git or to this app." },
        ],
      });
      yield* mode("docs", 0o700);
      yield* remove("docs");

      // The name was free when the upload started.
      const { uploads: started } = yield* uploads.start({
        cwd,
        files: [{ path: "late.txt", size: 3 }],
        ifTaken: "ask",
      });
      yield* save("late.txt", "from an agent");
      expect(yield* uploads.receive(started[0]?.id ?? "", 0, Stream.succeed(bytes("new")))).toEqual(
        {
          received: 3,
          refused: "“late.txt” already exists.",
        },
      );
      expect(yield* read("late.txt")).toEqual(Option.some("from an agent"));
      expect(yield* names(".t3/userdata/fork-uploads")).toEqual([]);
      expect(yield* names()).toEqual(["late.txt", "run (2).sh", "run (3).sh", "run.sh"]);
    }),
  ),
);

it.effect("copies a tree without merging, following links or publishing a partial folder", () =>
  onMachine(({ cwd, files, save, read, names, link }) =>
    Effect.gen(function* () {
      const copy = (path: string, to: string) => files.copy({ cwd, path, to });
      yield* save("source/deep and spaced/a", "original");
      yield* copy("source", "target");
      yield* save("source/deep and spaced/a", "changed");
      expect(yield* refusal(copy("source", "target"))).toContain("already exists");
      expect(yield* read("target/deep and spaced/a")).toEqual(Option.some("original"));
      yield* copy("target/deep and spaced/a", "single");
      expect(yield* read("single")).toEqual(Option.some("original"));
      yield* refusal(copy("source", "source/sub"));
      yield* refusal(copy("source", "../outside"));
      yield* link("../target", "source/link");
      yield* refusal(copy("source", "partial"));
      yield* save("other/.git/config", "private");
      yield* refusal(copy("other", "partial"));
      expect(yield* names()).not.toContain("partial");
    }),
  ),
);
