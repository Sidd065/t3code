import { useNowMinute } from "../hooks/useNowMinute";

/** `useNowMinute` has no offset, and `Date.parse` reads a time without one as local time. */
export const useNowMinuteMs = () => Date.parse(`${useNowMinute()}Z`);
