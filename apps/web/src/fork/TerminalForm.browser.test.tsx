import "~/index.css";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ForkTerminalCreate } from "@t3tools/contracts/fork/rpc";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { TerminalForm } from "./TerminalForm";

const button = (name: string) => page.getByRole("button", { name });
const field = (name: string) => page.getByRole("textbox", { name });
const instanceId = ProviderInstanceId.make("example");
function launchForm() {
  const calls: Array<typeof ForkTerminalCreate.Type> = [];
  return {
    calls,
    form: (
      <TerminalForm
        initial="/path with spaces"
        machineName="Remote"
        home="/remote/home"
        accounts={[{ key: "account/example", instanceId, label: "Example", command: "codex" }]}
        cancel={() => {}}
        launch={async (input) => {
          calls.push(input);
          return undefined;
        }}
      />
    ),
  };
}
async function choose(name: string) {
  await page.getByRole("combobox", { name: "Start" }).click();
  await page.getByRole("option", { name }).click();
}
describe("Terminal launch form", () => {
  it("prefills a folder without starting a terminal and expands home on the selected machine", async () => {
    const { calls, form } = launchForm();
    await using _screen = await render(form);
    await expect.element(field("Working folder")).toHaveValue("/path with spaces");
    await userEvent.fill(field("Name (optional)"), "Inspector");
    await userEvent.fill(field("Working folder"), "relative");
    await expect.element(button("Start shell")).toBeDisabled();
    await userEvent.fill(field("Working folder"), "~/folder");
    await userEvent.fill(field("Shell executable (optional)"), "/bin/sh");
    expect(calls).toEqual([]);
    await button("Start shell").click();
    expect(calls).toEqual([{ cwd: "/remote/home/folder", name: "Inspector", shell: "/bin/sh" }]);
  });
  it("requires an explicit click to run a command and excludes it from a plain shell and account launch", async () => {
    const { calls, form } = launchForm();
    await using _screen = await render(form);
    await choose("Custom command");
    await expect.element(button("Run command")).toBeDisabled();
    await userEvent.fill(field("Command to run on Remote"), "pwd");
    await userEvent.keyboard("{Enter}");
    expect(calls).toEqual([]);
    await button("Run command").click();
    await choose("Shell");
    await button("Start shell").click();
    await choose("Example");
    await button("Start account session").click();
    expect(calls).toEqual([
      { cwd: "/path with spaces", command: "pwd" },
      { cwd: "/path with spaces" },
      { cwd: "/path with spaces", command: "codex", providerInstanceId: instanceId },
    ]);
  });
});
