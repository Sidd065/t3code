import { fileLocation, folderPath } from "@t3tools/client-runtime/fork/fileLocation";
import { describe, expect, it } from "vite-plus/test";

import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveMarkdownFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "./filePath";

describe("resolveFileLinkPath", () => {
  it.each([
    ["/home/maria/project", "~/.agents/AGENTS.md", "/home/maria/.agents/AGENTS.md"],
    ["C:\\Users\\maria\\project", "~\\.agents\\AGENTS.md", "C:\\Users\\maria\\.agents\\AGENTS.md"],
  ])("expands a home link from %s", (cwd, path, expected) => {
    expect(resolveFileLinkPath(cwd, path)).toBe(expected);
    expect(fileRoutePathSegments(expected).join("/")).toBe(expected);
  });

  it("resolves a ../ link above the workspace root like web, but not above /", () => {
    expect(resolveFileLinkPath("/repo/apps/web", "../../packages/shared/src/x.ts")).toBe(
      "/repo/packages/shared/src/x.ts",
    );
    expect(resolveFileLinkPath("/repo/apps/web", "../../../../x.ts")).toBeNull();
  });
});

describe("resolveMarkdownFileLinkPath", () => {
  it("collapses ../ in a link relative to the markdown file's folder", () => {
    expect(resolveMarkdownFileLinkPath("/repo", "/repo/docs/internals", "../operations/a.md")).toBe(
      "/repo/docs/operations/a.md",
    );
  });

  it("keeps an absolute link's ../ for the filesystem to resolve", () => {
    expect(
      resolveMarkdownFileLinkPath("/repo", "/repo/docs", "/tmp/artifacts/link/../only.txt"),
    ).toBe("/tmp/artifacts/link/../only.txt");
  });
});

describe("resolveWorkspaceRelativeFilePath", () => {
  it("converts absolute paths inside the workspace", () => {
    expect(
      resolveWorkspaceRelativeFilePath("/Users/julius/repo", "/Users/julius/repo/src/main.ts"),
    ).toBe("src/main.ts");
    expect(resolveWorkspaceRelativeFilePath("C:\\repo", "c:\\repo\\src\\main.ts")).toBe(
      "src/main.ts",
    );
  });

  it("rejects paths outside the workspace", () => {
    expect(resolveWorkspaceRelativeFilePath("/repo", "/other/main.ts")).toBeNull();
    expect(resolveWorkspaceRelativeFilePath("/repo", "../other/main.ts")).toBeNull();
    expect(resolveWorkspaceRelativeFilePath("/repo", "/repo/../outside.txt")).toBeNull();
    expect(resolveWorkspaceRelativeFilePath(null, "/repo/main.ts")).toBeNull();
  });
});

describe("Android folder navigation", () => {
  it("keeps the project for file routes while browsing siblings and nested search results", () => {
    const project = "/work/app";
    const at = (history: readonly string[]) => fileLocation(project, project, history);
    const start = at([]);
    const parent = at(start.visit(start.parent!));
    const sibling = at(parent.visit(parent.child("app docs")));
    const file = sibling.file("drafts/one #1.md");
    expect(fileRoutePathSegments(file).join("/")).toBe("/work/app docs/drafts/one #1.md");
    expect(resolveWorkspaceRelativeFilePath(project, file)).toBeNull();
    expect(at(sibling.back!).path).toBe("/work");
    expect(at(sibling.visit("/work/app/src")).file("index.ts")).toBe("src/index.ts");
    expect(at(sibling.visit(project)).path).toBe(project);
  });

  it("uses only the connected home, with absolute breadcrumb targets and no parent above root", () => {
    expect(folderPath("~/docs")).toBeNull();
    expect(folderPath("relative")).toBeNull();
    expect(folderPath("~other")).toBeNull();
    expect(folderPath("/wrong\npath")).toBeNull();
    const path = folderPath("~/a folder//./child/../b", "/remote/home")!;
    const here = fileLocation("/project", "/project", [path]);
    expect(here.path).toBe("/remote/home/a folder/b");
    expect(here.crumbs[2]?.path).toBe("/remote/home");
    const root = fileLocation("/project", "/project", [folderPath("/../../")!]);
    expect(root.parent).toBeUndefined();
    expect(root.file("item")).toBe("/item");
  });
});
