import type { ForkAccountRow } from "@t3tools/client-runtime/fork/accounts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { create } from "zustand";

export type MoveThreadsRequest =
  | { readonly type: "threads"; readonly threads: ReadonlyArray<EnvironmentThreadShell> }
  /** Also the older threads that the sidebar does not show. */
  | { readonly type: "account"; readonly row: ForkAccountRow };

export const useMoveThreadsRequest = create<{
  readonly request: (MoveThreadsRequest & { readonly key: number }) | null;
}>(() => ({ request: null }));

export const openMoveThreadsDialog = (request: MoveThreadsRequest) =>
  useMoveThreadsRequest.setState((before) => ({
    request: { ...request, key: (before.request?.key ?? 0) + 1 },
  }));

export const closeMoveThreadsDialog = () => useMoveThreadsRequest.setState({ request: null });
