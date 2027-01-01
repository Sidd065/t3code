import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkFileKind, ForkUploadState } from "@t3tools/contracts/fork/files";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { createFileActions } from "./fileActions.ts";
import type { FileNotice, FilesApp, TakenAnswer } from "./fileCalls.ts";
import type { FileToSend } from "./upload.ts";

const root = {
  environmentId: EnvironmentId.make("environment:1"),
  cwd: "/work/shop-7",
  name: "Shop",
};
const entry = (path: string, kind: ForkFileKind = "file") => ({ path, kind });
const fileOf = (path: string): FileToSend => ({
  path,
  size: 3,
  read: (start, end) => Promise.resolve(new Uint8Array(end - start)),
});

class NoRoom extends Schema.TaggedError<NoRoom>()("NoRoom", {}) {
  override readonly message = "There is no room.";
}

/** A machine with some files, and a person who answers each question with the next of `answers`. */
function makeApp(names: ReadonlyArray<string>, answers: ReadonlyArray<TakenAnswer | boolean> = []) {
  const files = new Set(names);
  const uploads = new Map<string, string>();
  const [asked, cancelled]: [Array<string>, Array<string>] = [[], []];
  const notices: Array<FileNotice> = [];
  const next = (title: string) => answers[asked.push(title) - 1];
  /** What becomes of the next calls instead: no answer comes, or a refusal. */
  const faults: Array<"lost" | "refused"> = [];
  const command = <Input, Output>(run: (input: Input) => Output) => ({
    label: "stand-in",
    run: (_: unknown, { input }: { readonly input: Input }) =>
      Effect.suspend(() => {
        const fault = faults.shift();
        if (fault === "lost") return Effect.interrupt;
        return fault === "refused" ? Effect.fail(new NoRoom()) : Effect.sync(() => run(input));
      }),
  });
  let ids = 0;
  const commands: FilesApp["commands"] = {
    createFile: command(({ path }) => ({ path })),
    moveFile: command(({ to }) => ({ path: to })),
    copyFile: command(({ to }) => {
      files.add(to);
      return { path: to };
    }),
    restoreFiles: command(({ ids: paths }) => {
      paths.forEach((path) => files.add(path));
      return { paths, failed: [] };
    }),
    deleteFiles: command(({ paths, forGood }) => {
      const withoutTrash = forGood ? [] : paths.filter((path) => path.startsWith("stick/"));
      const busy = paths.filter((path) => path.startsWith("busy/"));
      const gone = paths.filter((path) => !withoutTrash.includes(path) && !busy.includes(path));
      gone.forEach((path) => files.delete(path));
      const failed = busy.map((path) => ({ path, message: `“${path}” is in use.` }));
      return { ids: forGood ? [] : gone, withoutTrash, failed };
    }),
    startUploads: command(({ files: wanted, ifTaken }) => {
      const refused = wanted.filter(({ path }) => path.startsWith("locked/"));
      const taken = ifTaken === "ask" ? wanted.filter(({ path }) => files.has(path)) : [];
      const started = wanted.filter((file) => !taken.includes(file) && !refused.includes(file));
      return {
        taken: taken.map(({ path }) => path),
        refused: refused.map(({ path }) => ({ path, message: `“${path}” cannot be written.` })),
        uploads: started.map(({ path }) => {
          const id = `id${++ids}`;
          uploads.set(id, ifTaken === "keepBoth" && files.has(path) ? `${path} (2)` : path);
          return { path, id };
        }),
      };
    }),
    cancelUploads: command(({ ids: stopped }) => void cancelled.push(...stopped)),
  };
  const fetch = async (address: string) => {
    const path = uploads.get(new URL(address).pathname.split("/").at(-1) ?? "");
    if (path !== undefined) files.add(path);
    const state: ForkUploadState = { received: 3, path: path ?? "?" };
    return { status: 200, json: () => Promise.resolve(state) };
  };
  const registry = AtomRegistry.make();
  const actions = createFileActions({
    registry,
    commands,
    target: () => ({ address: () => "https://machine.example", fetch }),
    confirm: ({ title }) => Promise.resolve(next(title) === true),
    askForName: () => {},
    askTaken: ({ title }) => {
      const answer = next(title);
      return Promise.resolve(typeof answer === "string" ? answer : null);
    },
    tell: (notice) => void notices.push(notice),
    tellBusy: () => () => {},
  });
  const told = () => notices.map(({ title, detail }) => (detail ? `${title}: ${detail}` : title));
  return { actions, asked, cancelled, faults, files, notices, registry, told };
}

it("deletes files at once with an undo, and asks before a folder and before a loss", async () => {
  // On Linux a name can contain a backslash.
  const names = ["a\\1.txt", "docs", "stick/b.txt", "busy/c.txt"];
  const { actions, asked, files, notices, registry, told } = makeApp(names, [false, true]);
  const changes = actions.changesAtom(root.environmentId);
  registry.mount(changes);

  expect(await actions.remove(root, [entry("docs", "directory")])).toEqual([]);
  expect([asked, told()]).toEqual([["Delete the folder “docs”?"], []]);

  const chosen = [entry("a\\1.txt"), entry("stick/b.txt"), entry("busy/c.txt")];
  expect(await actions.remove(root, chosen)).toEqual([entry("a\\1.txt"), entry("stick/b.txt")]);
  expect(asked.at(-1)).toBe("Delete “b.txt” for good?");
  expect(told()).toEqual([
    "Deleted “a\\1.txt”",
    "Not deleted: “busy/c.txt” is in use.",
    "Deleted “b.txt”",
  ]);
  expect(notices.map(({ undo }) => undo !== undefined)).toEqual([true, false, false]);

  const { count: before } = registry.get(changes);
  notices[0]?.undo?.();
  await expect.poll(() => [...files]).toEqual(["docs", "busy/c.txt", "a\\1.txt"]);
  await expect.poll(() => registry.get(changes).count).toBe(before + 1);
});

it("asks once about names that are taken, and does what the person says", async () => {
  const photos = [fileOf("a.jpg"), fileOf("b.jpg"), fileOf("b.jpg")];
  const upload = async (answer: TakenAnswer) => {
    const app = makeApp(["a.jpg"], [answer]);
    await app.actions.upload(root, "", { files: photos, unreadable: [], hasGit: false });
    expect(app.asked).toEqual(["“a.jpg” is already in Shop"]);
    return { files: [...app.files], told: app.told(), cancelled: app.cancelled };
  };
  const others = ["b.jpg", "b (2).jpg"];
  const [skip, both, replace] = [
    await upload("skip"),
    await upload("keepBoth"),
    await upload("replace"),
  ];
  expect(skip).toMatchObject({ files: ["a.jpg", ...others], told: ["Uploaded 2 files to Shop"] });
  expect(both.files.toSorted()).toEqual(["a.jpg", "a.jpg (2)", ...others].toSorted());
  expect(replace).toMatchObject({
    files: ["a.jpg", ...others],
    told: ["Uploaded 3 files to Shop"],
  });
  expect(await upload(null)).toEqual({ files: ["a.jpg"], told: [], cancelled: ["id1", "id2"] });
});

it("does not call a change undone when only its answer got lost, and starts an upload again", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { actions, cancelled, faults, files, registry, told } = makeApp(["a.txt"]);
  const changes = actions.changesAtom(root.environmentId);

  faults.push("lost");
  expect(await actions.remove(root, [entry("a.txt")])).toEqual([]);
  expect(told()).toEqual([
    "Perhaps not deleted: The connection broke before the machine answered. The list shows whether it is done.",
  ]);
  expect(registry.get(changes).count).toBe(1);

  faults.push("lost", "lost");
  const picked = {
    files: [fileOf("b.txt"), fileOf("locked/c.txt")],
    unreadable: ["d"],
    hasGit: true,
  };
  const upload = actions.upload(root, "", picked);
  await vi.advanceTimersByTimeAsync(3_000);
  await upload;
  expect([...files]).toEqual(["a.txt", "b.txt"]);
  expect(told().at(-1)).toBe(
    "2 of 3 files not uploaded: “d” cannot be read on this device.\n“locked/c.txt” cannot be written.\n“.git” was left out. Only Git itself writes there.",
  );
  expect(cancelled).toEqual(["id1"]);

  faults.push("refused");
  await actions.upload(root, "", { files: [fileOf("huge.iso")], unreadable: [], hasGit: false });
  expect(told().at(-1)).toBe("“huge.iso” was not uploaded: There is no room.");
});

it("pastes independent roots, keeps failures for retry and stops before the next item", async () => {
  const { actions, files, faults, told } = makeApp([]);
  const stop = new AbortController();
  const chosen = [entry("docs", "directory"), entry("docs/a"), entry("a"), entry("b/a")];
  faults.push("refused");
  expect(await actions.paste(root, chosen, "target", false, stop.signal)).toEqual([chosen[0]]);
  expect([...files]).toEqual(["target/a", "target/a (2)"]);
  expect(told()[0]).toContain("Copied 2 of 3");
  await actions.paste(root, [entry("a")], "", false, stop.signal);
  expect(files.has("Copy of a")).toBe(true);
  stop.abort();
  expect(await actions.paste(root, chosen, "target", true, stop.signal)).toHaveLength(3);
});
