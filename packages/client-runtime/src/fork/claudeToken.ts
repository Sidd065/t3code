/** Claude accounts that are only a setup token, under one id on every machine. */
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";

import { newProviderInstanceId, takenProviderInstanceIds } from "../newProvider.ts";
import { nextProviderEnvironmentWithFieldValue } from "../providerEnvironmentVariables.ts";
import type { ForkAccountPlace, ForkAccountRow } from "./accounts.ts";
import type { ForkMachine } from "./machines.ts";

export const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const TOKEN = { name: "CLAUDE_CODE_OAUTH_TOKEN" } as const;

/** What `claude setup-token` prints can come with line breaks of the terminal in it. */
export const cleanToken = (text: string) => text.replace(/\s+/g, "");

export function claudeTokenProblem(token: string): string | null {
  if (token === "") return "Paste the token.";
  return token.startsWith("sk-ant-oat")
    ? null
    : "This is no setup token. Run `claude setup-token` and paste the whole line that starts with sk-ant-oat.";
}

export function accountNameProblem(name: string, taken: ReadonlyArray<string>): string | null {
  if (name.trim() === "") return "Give the account a name.";
  return taken.includes(name.trim()) ? "Another account has this name." : null;
}

export const hasClaudeToken = ({ instance }: ForkAccountPlace) =>
  instance.explicitInstance?.environment?.some(({ name }) => name === TOKEN.name) === true;

/** An id that is free on every machine, so that the account has the same one everywhere. */
export const newClaudeAccountId = (label: string, machines: ReadonlyArray<ForkMachine>) =>
  ProviderInstanceId.make(
    newProviderInstanceId(
      { driver: CLAUDE_DRIVER, label, instanceIdOverride: null },
      takenProviderInstanceIds(
        ...machines.flatMap(({ config }) => (config === null ? [] : [config.settings])),
      ),
    ),
  );

/** Puts the token on a machine, and keeps what else is set for the account there. */
export function saveClaudeToken(input: {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly token: string;
  readonly place: ForkAccountPlace | undefined;
}): ProviderInstanceMutation {
  const before = input.place?.instance.explicitInstance;
  return {
    operation: before === undefined ? "create" : "upsert",
    instanceId: input.instanceId,
    instance: {
      ...before,
      driver: CLAUDE_DRIVER,
      displayName: input.name.trim(),
      enabled: before?.enabled ?? true,
      environment: nextProviderEnvironmentWithFieldValue(before?.environment, TOKEN, input.token),
    },
  };
}

/** Changes the account wherever it is, such as its name or whether it is on. */
export const changeAccount = (
  { driver, instanceId }: Pick<ForkAccountRow, "driver" | "instanceId">,
  { instance }: ForkAccountPlace,
  change: { readonly displayName?: string; readonly enabled?: boolean },
): ProviderInstanceMutation => ({
  operation: "upsert",
  instanceId,
  instance: { ...(instance.explicitInstance ?? { driver }), ...change },
});
