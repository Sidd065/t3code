const HOUR = 60;
const DAY = 24 * HOUR;

/** "12m left", "23h left", "6d left", as T3 Code says it of its pairing links, in one line. */
export function timeLeft(endsAt: string, now: number): string {
  const minutes = Math.max(1, Math.round((Date.parse(endsAt) - now) / 60_000));
  const left = (count: number, unit: string) => `${Math.round(count)}${unit}\u00A0left`;
  if (minutes < HOUR) return left(minutes, "m");
  return minutes < 2 * DAY ? left(minutes / HOUR, "h") : left(minutes / DAY, "d");
}
