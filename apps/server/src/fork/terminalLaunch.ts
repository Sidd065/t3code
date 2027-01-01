import type { ForkTerminalCreate } from "@t3tools/contracts/fork/rpc";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type { TerminalManager } from "../terminal/Manager.ts";

// Only the first spawn gets the explicit command. Reattachment and recovery never replay it.
export const TerminalLaunch = Context.Reference<
  Pick<typeof ForkTerminalCreate.Type, "shell" | "command" | "name">
>("t3/fork/TerminalLaunch", { defaultValue: () => ({}) });

export const createTerminal = Effect.fn("fork.createTerminal")(function* (
  manager: TerminalManager["Service"],
  input: typeof ForkTerminalCreate.Type,
) {
  const random = yield* SecureRandom.SecureRandom;
  const target = {
    threadId: "fork-terminal-" + (yield* random.uuidV4()),
    terminalId: yield* random.uuidV4(),
  };
  const opened = yield* manager
    .open(
      {
        ...target,
        cwd: input.cwd,
        ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
      },
      { closeOnInterrupt: true },
    )
    .pipe(Effect.provideService(TerminalLaunch, input));
  if (opened.status === "error") {
    yield* manager.close({ ...target, deleteHistory: true }).pipe(Effect.ignore);
    return yield* Effect.fail({ message: opened.error ?? "The shell could not start." });
  }
  return target;
});
