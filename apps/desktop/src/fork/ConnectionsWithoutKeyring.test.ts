import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as ConnectionsWithoutKeyring from "./ConnectionsWithoutKeyring.ts";

const catalogOf = (...labels: ReadonlyArray<string>) =>
  JSON.stringify({ schemaVersion: 1, targets: [], profiles: [], credentials: [], labels });

it.layer(NodeServices.layer)("connections on a Linux desktop", (it) => {
  it.effect("are kept without a keyring and move into it once there is one", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const hasKeyring = yield* Ref.make(false);
      const layerSafeStorage = Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
        isEncryptionAvailable: Ref.get(hasKeyring),
        encryptString: (text) =>
          Effect.succeed(new TextEncoder().encode([...text].toReversed().join(""))),
        decryptString: (bytes) =>
          Effect.succeed([...new TextDecoder().decode(bytes)].toReversed().join("")),
        selectedStorageBackend: Effect.succeedNone,
      });
      const layerEnvironment = DesktopEnvironment.layer({
        dirname: "/repo/apps/desktop/src",
        homeDirectory: home,
        platform: "linux",
        processArch: "x64",
        appVersion: "1.2.3",
        appPath: "/repo",
        isPackaged: true,
        resourcesPath: "/missing/resources",
        runningUnderArm64Translation: false,
      }).pipe(Layer.provide(DesktopConfig.layerTest({ T3CODE_HOME: home })));

      yield* Effect.gen(function* () {
        const { path, stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const files = Effect.map(fileSystem.readDirectory(stateDir), (names) => names.toSorted());
        const unprotected = "connection-catalog.unprotected.json";

        assert.deepStrictEqual(yield* store.get, Option.none());
        assert.isTrue(yield* store.set(catalogOf("laptop")));
        assert.deepStrictEqual(yield* store.get, Option.some(catalogOf("laptop")));
        assert.deepStrictEqual(yield* files, [unprotected]);
        const { mode } = yield* fileSystem.stat(path.join(stateDir, unprotected));
        assert.strictEqual(mode & 0o777, 0o600);

        yield* Ref.set(hasKeyring, true);
        assert.deepStrictEqual(yield* store.get, Option.some(catalogOf("laptop")));
        assert.isTrue(yield* store.set(catalogOf("laptop", "desk")));
        assert.deepStrictEqual(yield* files, ["connection-catalog.json"]);

        // What the keyring protects outlives a time without it.
        yield* Ref.set(hasKeyring, false);
        assert.isTrue(yield* store.set(catalogOf("phone")));
        assert.deepStrictEqual(yield* store.get, Option.some(catalogOf("phone")));
        yield* Ref.set(hasKeyring, true);
        assert.deepStrictEqual(yield* store.get, Option.some(catalogOf("laptop", "desk")));
      }).pipe(
        Effect.provide(
          ConnectionsWithoutKeyring.layer.pipe(
            Layer.provide(DesktopConnectionCatalogStore.layer),
            Layer.provide(DesktopSavedEnvironments.layer),
            Layer.provideMerge(
              Layer.mergeAll(layerEnvironment, layerSafeStorage, NodeCrypto.layer),
            ),
          ),
        ),
      );
    }),
  );
});
