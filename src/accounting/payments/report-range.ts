import { BadRequestException } from '@nestjs/common';

/** Calendar days in India, which has no daylight saving. */
export const REPORT_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET = '+05:30';
const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_RANGE_DAYS = 1096;
export const TREND_MONTHS = 12;

/** `from` and `to` are inclusive days; the instants are `[start, end)`. */
export interface ReportRange {
  from: string;
  to: string;
  start: Date;
  end: Date;
}

interface Day {
  year: number;
  month: number;
  day: number;
}

export function parseReportRange(from: string, to: string): ReportRange {
  const first = parseDay(from, 'from');
  const last = parseDay(to, 'to');
  const days = dayNumber(last) - dayNumber(first) + 1;
  if (days < 1) {
    throw new BadRequestException('from must be on or before to');
  }
  if (days > MAX_RANGE_DAYS) {
    throw new BadRequestException(
      `The date range cannot be longer than ${MAX_RANGE_DAYS} days`,
    );
  }
  return rangeOf(from, to);
}

/**
 * The period a report is compared with. A range that starts on the 1st is
 * compared with the same dates in the month(s) before it, so a month to date
 * lines up with the same days last month. Anything else is compared with the
 * span of equal length that ends the day before.
 */
export function previousRange(range: ReportRange): ReportRange {
  const first = parseDay(range.from, 'from');
  const last = parseDay(range.to, 'to');
  if (first.day === 1) {
    const months = monthIndex(last) - monthIndex(first) + 1;
    const start = fromMonthIndex(monthIndex(first) - months, 1);
    const endMonth = monthIndex(last) - months;
    const wholeMonth = last.day === daysInMonth(monthIndex(last));
    const endDay = wholeMonth
      ? daysInMonth(endMonth)
      : Math.min(last.day, daysInMonth(endMonth));
    return rangeOf(format(start), format(fromMonthIndex(endMonth, endDay)));
  }
  const days = dayNumber(last) - dayNumber(first) + 1;
  return rangeOf(
    format(fromDayNumber(dayNumber(first) - days)),
    format(fromDayNumber(dayNumber(first) - 1)),
  );
}

/**
 * The twelve whole months ending with the current month in India. It does not
 * follow the report's range, so choosing a month never moves the chart.
 */
export function trendWindow(now: Date): {
  months: string[];
  start: Date;
  end: Date;
} {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const lastMonth = monthIndex(parseDay(today, 'today'));
  const firstMonth = lastMonth - (TREND_MONTHS - 1);
  const months = Array.from({ length: TREND_MONTHS }, (_, offset) =>
    format(fromMonthIndex(firstMonth + offset, 1)).slice(0, 7),
  );
  const { start, end } = rangeOf(
    format(fromMonthIndex(firstMonth, 1)),
    format(fromMonthIndex(lastMonth, daysInMonth(lastMonth))),
  );
  return { months, start, end };
}

function rangeOf(from: string, to: string): ReportRange {
  return {
    from,
    to,
    start: new Date(`${from}T00:00:00.000${IST_OFFSET}`),
    end: new Date(
      new Date(`${to}T00:00:00.000${IST_OFFSET}`).getTime() + DAY_MS,
    ),
  };
}

function parseDay(value: string, name: string): Day {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (match) {
    const day = {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
    };
    if (day.year >= 2000 && format(fromDayNumber(dayNumber(day))) === value) {
      return day;
    }
  }
  throw new BadRequestException(`${name} must be a date as YYYY-MM-DD`);
}

function dayNumber({ year, month, day }: Day): number {
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

function fromDayNumber(value: number): Day {
  const date = new Date(value * DAY_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function monthIndex({ year, month }: Day): number {
  return year * 12 + (month - 1);
}

function fromMonthIndex(index: number, day: number): Day {
  return { year: Math.floor(index / 12), month: (index % 12) + 1, day };
}

function daysInMonth(index: number): number {
  return new Date(
    Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0),
  ).getUTCDate();
}

function format({ year, month, day }: Day): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
