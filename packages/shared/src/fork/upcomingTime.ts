// oxlint-disable effecttsgo/global-date -- names a time by the calendar of the person who reads it.
const DAY_MS = 24 * 60 * 60_000;

/** How a person reads times. Without a zone, the one of this device counts. */
export interface Clock {
  readonly time: (iso: string) => string;
  readonly timeZone?: string;
}

/** "14:32", "tomorrow at 14:32", "Wed 14:32", or "12 Jan 14:32" when that is over a week away. */
export function upcomingTime(iso: string, now: number, clock: Clock): string {
  const { day, time, isNear } = partsOf(iso, now, clock);
  return day === null ? time : isNear ? `${day} at ${time}` : `${day} ${time}`;
}

/** The same inside a sentence: "at 14:32", "tomorrow at 14:32", "on Wed at 14:32". */
export function atUpcomingTime(iso: string, now: number, clock: Clock): string {
  const { day, time, isNear } = partsOf(iso, now, clock);
  return day === null ? `at ${time}` : `${isNear ? "" : "on "}${day} at ${time}`;
}

/** The calendar day as a number of days. */
function dayOf(date: Date, timeZone: string | undefined): number {
  const options = { year: "numeric", month: "2-digit", day: "2-digit", timeZone } as const;
  return Date.parse(date.toLocaleDateString("en-CA", options)) / DAY_MS;
}

function partsOf(iso: string, now: number, { time: read, timeZone }: Clock) {
  const date = new Date(iso);
  const time = read(iso);
  const days = dayOf(date, timeZone) - dayOf(new Date(now), timeZone);
  if (days === 0) return { day: null, time };
  if (days === 1) return { day: "tomorrow", time, isNear: true };
  if (days === -1) return { day: "yesterday", time, isNear: true };
  const options: Intl.DateTimeFormatOptions =
    days > 1 && days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" };
  return { day: date.toLocaleDateString("en-GB", { ...options, timeZone }), time };
}
