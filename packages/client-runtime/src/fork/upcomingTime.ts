// oxlint-disable effecttsgo/global-date -- list rows and cards name a time by the calendar of the screen.
const DAY_MS = 24 * 60 * 60_000;

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** "14:32", "tomorrow at 14:32", "Wed 14:32", or "12 Jan 14:32" when that is over a week away. */
export function upcomingTime(iso: string, now: number, clock: (iso: string) => string): string {
  const { day, time, isNear } = partsOf(iso, now, clock);
  return day === null ? time : isNear ? `${day} at ${time}` : `${day} ${time}`;
}

/** The same inside a sentence: "at 14:32", "tomorrow at 14:32", "on Wed at 14:32". */
export function atUpcomingTime(iso: string, now: number, clock: (iso: string) => string): string {
  const { day, time, isNear } = partsOf(iso, now, clock);
  return day === null ? `at ${time}` : `${isNear ? "" : "on "}${day} at ${time}`;
}

function partsOf(iso: string, now: number, clock: (iso: string) => string) {
  const date = new Date(iso);
  const time = clock(iso);
  const days = Math.round((startOfDay(date) - startOfDay(new Date(now))) / DAY_MS);
  if (days === 0) return { day: null, time };
  if (days === 1) return { day: "tomorrow", time, isNear: true };
  if (days === -1) return { day: "yesterday", time, isNear: true };
  const options: Intl.DateTimeFormatOptions =
    days > 1 && days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" };
  return { day: date.toLocaleDateString("en-GB", options), time };
}
