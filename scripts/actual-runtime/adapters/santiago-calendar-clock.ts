import type { CalendarClock } from '../application/get-status.ts';

export const santiagoCalendarClock: CalendarClock = {
  startedAt: () => new Date().toISOString(),
  finishedAt: () => new Date().toISOString(),
  today: () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date()),
};
