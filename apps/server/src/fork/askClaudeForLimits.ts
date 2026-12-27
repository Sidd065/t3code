import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderUsageLimitsUpdate } from "@t3tools/contracts/providerUsageLimits";
import type { ClaudeSettings } from "@t3tools/contracts/settings";
import {
  providerProbeEnvironment,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcess from "effect/process/ChildProcess";

import { claudeRateLimitEventToUpdate } from "../provider/claudeUsageLimits.ts";
import {
  hasClaudeManagedMcpConfig,
  makeClaudeEnvironment,
} from "../provider/Drivers/ClaudeHome.ts";

export type ClaudeAnswer =
  | { readonly type: "limits"; readonly limits: ProviderUsageLimitsUpdate }
  /** Claude does not accept the token. */
  | { readonly type: "refused" }
  | { readonly type: "none" };

/** One word to the smallest model, without tools, hooks, the user's files or a saved session. */
const ONE_WORD = [
  ["-p", "Hi"],
  ["--system-prompt", "Answer with one word."],
  ["--model", "haiku"],
  ["--max-turns", "1"],
  ["--output-format", "stream-json"],
  ["--verbose"],
  ["--tools", ""],
  ["--setting-sources", ""],
  ["--settings", '{"disableAllHooks":true}'],
  ["--disable-slash-commands"],
  ["--no-session-persistence"],
].flat();

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      rate_limit_info: Schema.optional(Schema.Unknown),
      api_error_status: Schema.optional(Schema.Unknown),
    }),
  ),
);

function readAnswer(output: string): ClaudeAnswer {
  let answer: ClaudeAnswer = { type: "none" };
  for (const line of output.split("\n")) {
    const message = Option.getOrUndefined(decodeMessage(line));
    if (message?.api_error_status === 401 || message?.api_error_status === 403) {
      return { type: "refused" };
    }
    if (message?.rate_limit_info === undefined) continue;
    const limits = claudeRateLimitEventToUpdate(message.rate_limit_info as SDKRateLimitInfo, {
      overageIncluded: undefined,
    });
    if (limits !== undefined) answer = { type: "limits", limits };
  }
  return answer;
}

/** One account after the other, because each question starts Claude Code once. */
const inTurn = Semaphore.makeUnsafe(1);

/**
 * Claude tells an account that is only a setup token what is left of its limits in the answer to a
 * message, and nowhere else. So this sends one, through Claude Code like every other message.
 */
export const askClaudeForLimits = Effect.fn("fork.askClaudeForLimits")(
  function* (input: {
    readonly settings: ClaudeSettings;
    readonly environment: NodeJS.ProcessEnv;
    readonly cwd: string;
  }) {
    const { binaryPath } = input.settings;
    const env = providerProbeEnvironment(
      yield* makeClaudeEnvironment(input.settings, input.environment),
    );
    const isolated = (yield* hasClaudeManagedMcpConfig()) ? [] : ["--strict-mcp-config"];
    const { command, args, shell } = yield* resolveSpawnCommand(
      binaryPath,
      [...ONE_WORD, ...isolated],
      { env },
    );
    const { stdout } = yield* spawnAndCollect(
      binaryPath,
      ChildProcess.make(command, args, { env, cwd: input.cwd, shell, stdin: "ignore" }),
    );
    return readAnswer(stdout);
  },
  Effect.timeout("1 minute"),
  Effect.catchCause((cause) =>
    Effect.logWarning("fork.limits-not-read", { cause }).pipe(
      Effect.as<ClaudeAnswer>({ type: "none" }),
    ),
  ),
  inTurn.withPermits(1),
);
