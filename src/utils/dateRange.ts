const DEFAULT_TZ_OFFSET_MINUTES = -420; // WIB (UTC+7), matching Date.prototype.getTimezoneOffset()

/**
 * Parses a client timezone offset in minutes (as returned by Date.getTimezoneOffset()).
 * Defaults to WIB (-420) when omitted or invalid.
 */
export function parseTzOffset(rawOffset: unknown): number {
  if (rawOffset === undefined || rawOffset === null || rawOffset === '') {
    return DEFAULT_TZ_OFFSET_MINUTES;
  }
  const parsed = Number(rawOffset);
  if (!Number.isFinite(parsed) || parsed < -840 || parsed > 840) {
    return DEFAULT_TZ_OFFSET_MINUTES;
  }
  return parsed;
}

/**
 * Returns local calendar parts (year, month 1-12, day 1-31) for a Date in the client's timezone.
 */
export function getLocalDateParts(
  date: Date = new Date(),
  tzOffsetRaw?: unknown
): { year: number; month: number; day: number } {
  const tzOffsetMs = parseTzOffset(tzOffsetRaw) * 60 * 1000;
  const local = new Date(date.getTime() - tzOffsetMs);
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
  };
}

/**
 * Returns YYYY-MM-DD string for today in the client's timezone.
 */
export function getLocalTodayString(tzOffsetRaw?: unknown): string {
  const { year, month, day } = getLocalDateParts(new Date(), tzOffsetRaw);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Computes UTC start/end Date bounds for a calendar month in the client's timezone.
 */
export function getMonthDateRange(
  month?: unknown,
  year?: unknown,
  tzOffsetRaw?: unknown
): { month: number; year: number; startDate: Date; endDate: Date } {
  const tzOffsetMs = parseTzOffset(tzOffsetRaw) * 60 * 1000;
  const nowLocal = new Date(Date.now() - tzOffsetMs);

  const parsedMonth = month !== undefined && month !== '' ? Number(month) : NaN;
  const parsedYear = year !== undefined && year !== '' ? Number(year) : NaN;

  const targetMonth =
    Number.isInteger(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12
      ? parsedMonth
      : nowLocal.getUTCMonth() + 1;
  const targetYear =
    Number.isInteger(parsedYear) && parsedYear >= 1970
      ? parsedYear
      : nowLocal.getUTCFullYear();

  const startDate = new Date(Date.UTC(targetYear, targetMonth - 1, 1, 0, 0, 0, 0) + tzOffsetMs);
  const endDate = new Date(Date.UTC(targetYear, targetMonth, 0, 23, 59, 59, 999) + tzOffsetMs);

  return { month: targetMonth, year: targetYear, startDate, endDate };
}

/**
 * Computes UTC start/end Date bounds for a full calendar year in the client's timezone.
 */
export function getYearDateRange(
  year?: unknown,
  tzOffsetRaw?: unknown
): { year: number; startDate: Date; endDate: Date } {
  const tzOffsetMs = parseTzOffset(tzOffsetRaw) * 60 * 1000;
  const nowLocal = new Date(Date.now() - tzOffsetMs);

  const parsedYear = year !== undefined && year !== '' ? Number(year) : NaN;
  const targetYear =
    Number.isInteger(parsedYear) && parsedYear >= 1970
      ? parsedYear
      : nowLocal.getUTCFullYear();

  const startDate = new Date(Date.UTC(targetYear, 0, 1, 0, 0, 0, 0) + tzOffsetMs);
  const endDate = new Date(Date.UTC(targetYear, 11, 31, 23, 59, 59, 999) + tzOffsetMs);

  return { year: targetYear, startDate, endDate };
}

/**
 * Parses a date string (YYYY-MM-DD or ISO) into a UTC Date at start or end of that local day.
 */
function parseBoundaryDate(dateStr: string, isEnd: boolean, tzOffsetMs: number): Date {
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const utcMs = isEnd
      ? Date.UTC(year, month - 1, day, 23, 59, 59, 999)
      : Date.UTC(year, month - 1, day, 0, 0, 0, 0);
    return new Date(utcMs + tzOffsetMs);
  }

  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) {
    return parsed;
  }
  const local = new Date(parsed.getTime() - tzOffsetMs);
  const utcMs = isEnd
    ? Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 23, 59, 59, 999)
    : Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 0, 0, 0, 0);
  return new Date(utcMs + tzOffsetMs);
}

/**
 * Computes UTC start/end Date bounds for an explicit startDate/endDate filter in the client's timezone.
 */
export function getCustomDateRange(
  startDateStr: string,
  endDateStr: string,
  tzOffsetRaw?: unknown
): { start: Date; end: Date } {
  const tzOffsetMs = parseTzOffset(tzOffsetRaw) * 60 * 1000;
  return {
    start: parseBoundaryDate(startDateStr, false, tzOffsetMs),
    end: parseBoundaryDate(endDateStr, true, tzOffsetMs),
  };
}
