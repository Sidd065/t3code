/** Which project a conversation from outside of T3 Code belongs to. */
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as ProjectService from "../project/ProjectService.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

const isSame = (a: string, b: string) =>
  normalizeProjectPathForComparison(a) === normalizeProjectPathForComparison(b);

export const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const homeDir = path.resolve(yield* HostProcess.HomeDirectory);
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectService.ProjectService;

  /** The project of a folder, made when there is none. A repository in a project counts toward that. */
  const projectAt = Effect.fn("threadPlaces.projectAt")(function* (root: string) {
    const present = yield* projects.listShells();
    const project =
      present.find(({ workspaceRoot }) => isSame(workspaceRoot, root)) ??
      present.find(({ trackedFolders }) => trackedFolders?.some((it) => isSame(it.path, root)));
    if (project !== undefined) return project;
    const id = yield* random.uuidV4();
    const created = yield* projects.bootstrap({
      commandId: CommandId.make(`fork-history:project:${id}`),
      projectId: ProjectId.make(id),
      title: isSame(root, homeDir) ? "Home" : path.basename(root) || root,
      workspaceRoot: root,
    });
    return created.project;
  });

  /** For a folder that is gone: the project it was in, or else "Home". */
  const projectAround = Effect.fn("threadPlaces.projectAround")(function* (folder: string) {
    const around = (yield* projects.listShells())
      .filter(({ workspaceRoot }) => isWithinRoot(path, folder, workspaceRoot))
      .sort((a, b) => b.workspaceRoot.length - a.workspaceRoot.length)[0];
    return around ?? (yield* projectAt(homeDir));
  });

  return { projectAt, projectAround };
});

export type ThreadPlaces = Effect.Success<typeof make>;
