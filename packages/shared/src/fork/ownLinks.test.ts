import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, expect, it } from "vite-plus/test";

import { buildNewThreadLink } from "../promptLinks.ts";
import { hostedThreadLink, parseThreadLinkHref, replaceThreadLinks } from "../threadLinks.ts";
import { setLinkOrigins } from "./ownLinks.ts";

const environmentId = EnvironmentId.make("f5f79473-191b-4b0a-908e-2fde761ba322");
const thread = { environmentId, threadId: ThreadId.make("import:claudeAgent:1") };

afterEach(() => setLinkOrigins(() => null));

it("a copied link leads to the machine itself and is known everywhere", () => {
  setLinkOrigins(() => "https://machine.example");
  const link = hostedThreadLink(thread, "https://hosted.example");
  expect(link).toBe(`https://machine.example/threads/${environmentId}/import%3AclaudeAgent%3A1`);
  expect(buildNewThreadLink({ prompt: "go", origin: "https://hosted.example" })).toBe(
    "https://machine.example/new?prompt=go",
  );

  // A server and an agent get the link without knowing the address.
  setLinkOrigins(() => null);
  expect(parseThreadLinkHref(link)).toEqual({ ...thread, hosted: true });
  expect(
    replaceThreadLinks(
      `See ${link}, [this](${link}) and https://forum.example/threads/12.`,
      ({ threadId }, label) => `<${threadId} ${label ?? ""}>`,
    ),
  ).toBe(
    "See <import:claudeAgent:1 >, <import:claudeAgent:1 this> and https://forum.example/threads/12.",
  );
});
