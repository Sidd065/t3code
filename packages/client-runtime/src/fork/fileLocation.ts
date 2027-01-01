import * as Atom from "effect/reactivity/Atom";

export function folderPath(input: string, home?: string) {
  const path = input === "~" || input.startsWith("~/") ? home && home + input.slice(1) : input;
  if (!path?.startsWith("/") || /[\0\r\n]/.test(path)) return null;
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}

function breadcrumbs(path: string) {
  const result = [{ name: "/", path: "/" }];
  let prefix = "";
  for (const name of path.split("/").filter(Boolean)) {
    prefix += "/" + name;
    result.push({ name, path: prefix });
  }
  return result;
}

// A sheet closes to show a file. Keep its location through the transition to the inspector.
export const folderHistory = Atom.family((_scope: string) =>
  Atom.make<readonly string[]>([]).pipe(Atom.setIdleTTL(5 * 60_000)),
);

export function fileLocation(initial: string, workspace: string, history: readonly string[]) {
  const path = history.at(-1) ?? initial;
  const crumbs = breadcrumbs(path);
  const prefix = path.endsWith("/") ? path : path + "/";
  const child = (name: string) => prefix + name;
  const project = workspace.endsWith("/") ? workspace : workspace + "/";
  return {
    path,
    crumbs,
    parent: crumbs.at(-2)?.path,
    back: history.length ? history.slice(0, -1) : null,
    visit: (next: string) => (next === path ? history : [...history.slice(-63), next]),
    child,
    file: (name: string) => {
      if (path === workspace) return name;
      const absolute = child(name);
      return absolute.startsWith(project) ? absolute.slice(project.length) : absolute;
    },
    selection: (name: string | null | undefined) => {
      if (!name) return null;
      const absolute = name.startsWith("/") ? name : project + name;
      return absolute.startsWith(prefix) ? absolute.slice(prefix.length) : null;
    },
  };
}
