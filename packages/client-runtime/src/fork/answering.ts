/** How often a client says that the owner is writing an answer. Each time starts the wait again. */
const EVERY_MS = 20_000;

/** Calls `tell` at the first key of an answer, and again while the owner keeps writing. */
export function answeringSignal(tell: () => void): (now: number) => void {
  let toldAt = -EVERY_MS;
  return (now) => {
    if (now - toldAt < EVERY_MS) return;
    toldAt = now;
    tell();
  };
}
