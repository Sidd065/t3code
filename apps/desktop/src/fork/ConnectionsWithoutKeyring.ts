import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

/**
 * T3 Code stores no connection on a Linux desktop without a keyring, so no other machine could be
 * added there. Until there is one, they are kept in a file that only its owner can read, like the
 * server's own keys.
 */
export const layer = Layer.effect(
  DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
  Effect.gen(function* () {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (environment.platform !== "linux") return store;

    const fileSystem = yield* FileSystem.FileSystem;
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const filePath = environment.path.join(
      environment.stateDir,
      "connection-catalog.unprotected.json",
    );

    const getUnprotected = fileSystem.readFileString(filePath).pipe(
      Effect.asSome,
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeedNone
          : Effect.fail(
              new DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreReadError({
                catalogPath: filePath,
                cause,
              }),
            ),
      ),
    );

    return DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.of({
      get: store.get.pipe(
        Effect.flatMap(
          Option.match({
            onSome: (catalog) => Effect.succeedSome(catalog),
            onNone: () => getUnprotected,
          }),
        ),
      ),
      set: Effect.fn("fork.connectionsWithoutKeyring.set")(function* (catalog) {
        if (yield* store.set(catalog)) {
          yield* fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore({ log: true }));
          return true;
        }
        yield* writeFileStringAtomically({ filePath, contents: catalog }).pipe(
          Effect.provideContext(services),
          Effect.mapError(
            (cause) =>
              new DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreWriteError({
                operation: "replace-catalog-file",
                path: filePath,
                cause,
              }),
          ),
        );
        yield* Effect.logInfo("There is no keyring, so the connections are stored unprotected.", {
          filePath,
        });
        return true;
      }),
    });
  }),
);
