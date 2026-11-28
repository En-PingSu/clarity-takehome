/**
 * Business-day calendar shared by the world generator, the rules baseline, the
 * prototypes' date tools and the scorer.
 *
 * Assumptions (see README "Assumptions"):
 * - Business days are Monday to Friday, excluding US federal holidays
 *   (observed dates: a Saturday holiday is observed on Friday, a Sunday holiday on Monday).
 * - Wall-clock times are converted to dates in America/Vancouver.
 *
 * Every function works on ISO dates ("YYYY-MM-DD"); time-of-day never matters.
 */

export const TIME_ZONE = "America/Vancouver";

/** ISO date string, "YYYY-MM-DD". */
export type IsoDate = string;

const DAY_MS = 86_400_000;

function toUtc(date: IsoDate): number {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) throw new Error(`invalid ISO date: ${date}`);
  return Date.UTC(y, m - 1, d);
}

function fromUtc(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Weekday, 0 = Sunday ... 6 = Saturday. */
export function weekday(date: IsoDate): number {
  return new Date(toUtc(date)).getUTCDay();
}

/** Date in America/Vancouver for an ISO timestamp (or pass-through for a date). */
export function localDate(isoTimestamp: string): IsoDate {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoTimestamp)) return isoTimestamp;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid timestamp: ${isoTimestamp}`);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addCalendarDays(date: IsoDate, n: number): IsoDate {
  return fromUtc(toUtc(date) + n * DAY_MS);
}

export function calendarDaysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

function nthWeekdayOfMonth(year: number, month: number, wd: number, n: number): IsoDate {
  // month is 1-based
  const first = Date.UTC(year, month - 1, 1);
  const firstWd = new Date(first).getUTCDay();
  const offset = (wd - firstWd + 7) % 7;
  return fromUtc(first + (offset + (n - 1) * 7) * DAY_MS);
}

function lastWeekdayOfMonth(year: number, month: number, wd: number): IsoDate {
  const last = Date.UTC(year, month, 0); // day 0 of next month
  const lastWd = new Date(last).getUTCDay();
  const offset = (lastWd - wd + 7) % 7;
  return fromUtc(last - offset * DAY_MS);
}

function observed(date: IsoDate): IsoDate {
  const wd = weekday(date);
  if (wd === 6) return addCalendarDays(date, -1);
  if (wd === 0) return addCalendarDays(date, 1);
  return date;
}

export interface Holiday {
  date: IsoDate;
  name: string;
}

/** US federal holidays (5 U.S.C. 6103), observed dates, for one year. */
export function usFederalHolidays(year: number): Holiday[] {
  const pad = (m: number, d: number) => `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return [
    { date: observed(pad(1, 1)), name: "New Year's Day" },
    { date: nthWeekdayOfMonth(year, 1, 1, 3), name: "Birthday of Martin Luther King, Jr." },
    { date: nthWeekdayOfMonth(year, 2, 1, 3), name: "Washington's Birthday" },
    { date: lastWeekdayOfMonth(year, 5, 1), name: "Memorial Day" },
    { date: observed(pad(6, 19)), name: "Juneteenth National Independence Day" },
    { date: observed(pad(7, 4)), name: "Independence Day" },
    { date: nthWeekdayOfMonth(year, 9, 1, 1), name: "Labor Day" },
    { date: nthWeekdayOfMonth(year, 10, 1, 2), name: "Columbus Day" },
    { date: observed(pad(11, 11)), name: "Veterans Day" },
    { date: nthWeekdayOfMonth(year, 11, 4, 4), name: "Thanksgiving Day" },
    { date: observed(pad(12, 25)), name: "Christmas Day" },
  ];
}

const holidayCache = new Map<number, Set<IsoDate>>();

function holidaySet(year: number): Set<IsoDate> {
  let s = holidayCache.get(year);
  if (!s) {
    // New Year's Day of the next year can be observed on Dec 31 of this year.
    s = new Set([...usFederalHolidays(year), ...usFederalHolidays(year + 1)].map((h) => h.date));
    holidayCache.set(year, s);
  }
  return s;
}

export function isHoliday(date: IsoDate): boolean {
  return holidaySet(Number(date.slice(0, 4))).has(date);
}

export function isBusinessDay(date: IsoDate): boolean {
  const wd = weekday(date);
  return wd !== 0 && wd !== 6 && !isHoliday(date);
}

/** The n-th business day after `date` (n >= 1). n = 0 returns `date`. */
export function addBusinessDays(date: IsoDate, n: number): IsoDate {
  if (n < 0) throw new Error("addBusinessDays: n must be >= 0");
  let d = date;
  let left = n;
  while (left > 0) {
    d = addCalendarDays(d, 1);
    if (isBusinessDay(d)) left--;
  }
  return d;
}

/**
 * Full business days elapsed since `from`, as of `asOf`: business days d with
 * from < d < asOf. The as-of day itself has not elapsed (runs happen at 09:00).
 * Example: a message sent Tue 2026-11-24, as of Mon 2026-11-30 -> 2 (Nov 25, Nov 27;
 * Nov 26 is Thanksgiving).
 */
export function businessDaysElapsed(from: IsoDate, asOf: IsoDate): number {
  if (asOf <= from) return 0;
  let count = 0;
  let d = addCalendarDays(from, 1);
  while (d < asOf) {
    if (isBusinessDay(d)) count++;
    d = addCalendarDays(d, 1);
  }
  return count;
}

/**
 * Business days left until `deadline`, as of `asOf`: business days d with
 * asOf < d <= deadline. 0 means the deadline is today (or falls before the next
 * business day). Negative when the deadline has passed: minus the business days d
 * with deadline < d <= asOf.
 */
export function businessDaysUntil(asOf: IsoDate, deadline: IsoDate): number {
  if (deadline >= asOf) {
    let count = 0;
    let d = addCalendarDays(asOf, 1);
    while (d <= deadline) {
      if (isBusinessDay(d)) count++;
      d = addCalendarDays(d, 1);
    }
    return count;
  }
  let count = 0;
  let d = addCalendarDays(deadline, 1);
  while (d <= asOf) {
    if (isBusinessDay(d)) count++;
    d = addCalendarDays(d, 1);
  }
  return -count;
}

/** Deadline for a period of `days` starting the day after `start`. */
export function periodEnd(start: IsoDate, days: number, dayType: "calendar" | "business"): IsoDate {
  return dayType === "calendar" ? addCalendarDays(start, days) : addBusinessDays(start, days);
}
