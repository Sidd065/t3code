import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkFileKind, ForkUploadState } from "@t3tools/contracts/fork/files";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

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

/** A machine with some files, and a person who answers each question with the next of `answers`. */
function makeApp(names: ReadonlyArray<string>, answers: ReadonlyArray<TakenAnswer | boolean> = []) {
  const files = new Set(names);
  const uploads = new Map<string, string>();
  const [asked, cancelled]: [Array<string>, Array<string>] = [[], []];
  const notices: Array<FileNotice> = [];
  const next = (title: string) => answers[asked.push(title) - 1];
  const command = <Input, Output>(run: (input: Input) => Output) => ({
    label: "stand-in",
    run: (_: unknown, { input }: { readonly input: Input }) => Effect.sync(() => run(input)),
  });
  let ids = 0;
  const commands: FilesApp["commands"] = {
    createFile: command(({ path }) => ({ path })),
    moveFile: command(({ to }) => ({ path: to })),
    restoreFiles: command(({ ids: paths }) => {
      paths.forEach((path) => files.add(path));
      return { paths };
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
      const taken = ifTaken === "ask" ? wanted.filter(({ path }) => files.has(path)) : [];
      const started = wanted.filter((file) => !taken.includes(file));
      return {
        taken: taken.map(({ path }) => path),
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
  });
  const told = () => notices.map(({ title, detail }) => (detail ? `${title}: ${detail}` : title));
  return { actions, asked, cancelled, files, notices, registry, told };
}

it("deletes files at once with an undo, and asks before a folder and before a loss", async () => {
  const names = ["a.txt", "docs", "stick/b.txt", "busy/c.txt"];
  const { actions, asked, files, notices, registry, told } = makeApp(names, [false, true]);
  const changes = actions.changesAtom(root.environmentId);
  registry.mount(changes);

  expect(await actions.remove(root, [entry("docs", "directory")])).toEqual([]);
  expect([asked, told()]).toEqual([["Delete the folder “docs”?"], []]);

  const chosen = [entry("a.txt"), entry("stick/b.txt"), entry("busy/c.txt")];
  expect(await actions.remove(root, chosen)).toEqual([entry("a.txt"), entry("stick/b.txt")]);
  expect(asked.at(-1)).toBe("Delete “b.txt” for good?");
  expect(told()).toEqual([
    "Deleted “a.txt”",
    "Not deleted: “busy/c.txt” is in use.",
    "Deleted “b.txt”",
  ]);
  expect(notices.map(({ undo }) => undo !== undefined)).toEqual([true, false, false]);

  const { count: before } = registry.get(changes);
  notices[0]?.undo?.();
  await expect.poll(() => [...files]).toEqual(["docs", "busy/c.txt", "a.txt"]);
  await expect.poll(() => registry.get(changes).count).toBe(before + 1);
});

it("asks once about names that are taken, and does what the person says", async () => {
  const photos = [fileOf("a.jpg"), fileOf("b.jpg"), fileOf("b.jpg")];
  const upload = async (answer: TakenAnswer) => {
    const app = makeApp(["a.jpg"], [answer]);
    await app.actions.upload(root, "", photos);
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
