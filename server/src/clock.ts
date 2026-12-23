/** Injectable clock so tests and the eval harness can pin "today". */
let offsetMs = 0;
let fixed: number | null = null;

export function now(): number {
  return (fixed ?? Date.now()) + offsetMs;
}
export function setFixedTime(ms: number | null) {
  fixed = ms;
  offsetMs = 0;
}
export function advance(ms: number) {
  offsetMs += ms;
}

export const IST = 'Asia/Kolkata';

/** YYYY-MM-DD for the IST calendar day `dayOffset` days from now. */
export function istDate(dayOffset = 0, at = now()): string {
  const d = new Date(at + dayOffset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** 0 = Sunday ... 6 = Saturday, in IST. */
export function istWeekday(dayOffset = 0, at = now()): number {
  const d = new Date(at + dayOffset * 86_400_000);
  const name = new Intl.DateTimeFormat('en-US', { timeZone: IST, weekday: 'short' }).format(d);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

export function istHour(at = now()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', hour12: false }).format(new Date(at))) % 24;
}

/** Whole IST days between today and a YYYY-MM-DD date. */
export function dayOffsetOf(date: string, at = now()): number {
  const today = Date.parse(istDate(0, at) + 'T00:00:00Z');
  return Math.round((Date.parse(date + 'T00:00:00Z') - today) / 86_400_000);
}
