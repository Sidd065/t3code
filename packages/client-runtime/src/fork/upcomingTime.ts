// oxlint-disable effecttsgo/global-date -- list rows and cards name a time by the calendar of the screen.
const DAY_MS = 24 * 60 * 60_000;

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** "14:32", "tomorrow at 14:32", "Wed 14:32", or "12 Jan 14:32" when that is over a week away. */
export function upcomingTime(iso: string, now: number, clock: (iso: string) => string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = clock(iso);
  const days = Math.round((startOfDay(date) - startOfDay(new Date(now))) / DAY_MS);
  if (days === 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  if (days === -1) return `yesterday at ${time}`;
  const options: Intl.DateTimeFormatOptions =
    days > 1 && days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" };
  return `${date.toLocaleDateString("en-GB", options)} ${time}`;
}
