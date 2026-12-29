import { create } from "zustand";

/** By their keys. T3 Code's own sign of a held send is also there while a picture is made smaller. */
const useWaitingFields = create<{ readonly keys: ReadonlySet<string> }>(() => ({
  keys: new Set(),
}));

export const useWaitsForMachine = (key: string) => useWaitingFields(({ keys }) => keys.has(key));

/** Marks the message in a field as one that waits, until the returned function is called. */
export function showWaiting(key: string): () => void {
  useWaitingFields.setState(({ keys }) => ({ keys: new Set([...keys, key]) }));
  return () =>
    useWaitingFields.setState(({ keys }) => ({
      keys: new Set([...keys].filter((other) => other !== key)),
    }));
}
