import type { MoveThreadsRequest } from "@t3tools/client-runtime/fork/moveThreads";
import { create } from "zustand";

export const useMoveThreadsRequest = create<{
  readonly request: (MoveThreadsRequest & { readonly key: number }) | null;
}>(() => ({ request: null }));

export const openMoveThreadsDialog = (request: MoveThreadsRequest) =>
  useMoveThreadsRequest.setState((before) => ({
    request: { ...request, key: (before.request?.key ?? 0) + 1 },
  }));

export const closeMoveThreadsDialog = () => useMoveThreadsRequest.setState({ request: null });
