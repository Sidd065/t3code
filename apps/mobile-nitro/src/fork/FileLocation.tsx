import { useAtomValue } from "@effect/atom-react";
import { type fileLocation, folderPath } from "@t3tools/client-runtime/fork/fileLocation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { serverEnvironment } from "../state/server.ts";
import { Button } from "../ui/Button.tsx";
import { MenuChips } from "../ui/MenuChips.tsx";
import { useTheme } from "../ui/theme.ts";

export function FileLocation({
  location,
  workspace,
  environmentId,
  change,
}: {
  location: ReturnType<typeof fileLocation>;
  workspace: string;
  environmentId: EnvironmentId;
  change: (history: readonly string[]) => void;
}) {
  const theme = useTheme();
  const home = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.homeDirectory;
  const [draft, setDraft] = useState(location.path);
  const [error, setError] = useState(false);
  const visit = (path: string) => change(location.visit(path));
  return (
    <View layout={{ paddingHorizontal: 12 }}>
      <View layout={{ flexDirection: "row", alignItems: "center" }}>
        <TextInput
          defaultValue={location.path}
          verbatim
          placeholder="/ or ~/folder"
          onTextChanged={(event) => {
            setDraft(event.text);
            setError(false);
          }}
          layout={{ flex: 1, height: 44 }}
        />
        <Button
          label="Go"
          compact
          onPress={() => {
            const path = folderPath(draft, home);
            if (path) visit(path);
            else setError(true);
          }}
        />
      </View>
      {error ? (
        <Text fontSize={14} color={theme.danger}>
          Enter an absolute path starting with / or ~/.
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Button
          tone="text"
          compact
          label="Back"
          disabled={!location.back}
          onPress={() => change(location.back ?? [])}
        />
        <Button
          tone="text"
          compact
          label="Up"
          disabled={!location.parent}
          onPress={() => visit(location.parent ?? "/")}
        />
        <Button
          tone="text"
          compact
          label="Home"
          disabled={!home}
          onPress={() => {
            if (home) visit(home);
          }}
        />
        <Button tone="text" compact label="Project" onPress={() => visit(workspace)} />
      </View>
      <MenuChips
        inset={false}
        groups={location.crumbs.map(({ name, path }) => ({
          id: path,
          label: name,
          active: path === location.path,
          onPress: () => visit(path),
        }))}
      />
    </View>
  );
}
