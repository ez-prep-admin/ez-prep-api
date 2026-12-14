import { BadRequestException } from '@nestjs/common';
import { parseReportRange, previousRange, trendWindow } from './report-range';

const previous = (from: string, to: string) => {
  const range = previousRange(parseReportRange(from, to));
  return [range.from, range.to];
};

describe('parseReportRange', () => {
  it('covers whole IST days, both ends included', () => {
    const range = parseReportRange('2026-11-01', '2026-11-30');

    expect(range.start.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(range.end.toISOString()).toBe('2026-11-30T18:30:00.000Z');
  });

  it('accepts a single day and a leap day', () => {
    const range = parseReportRange('2028-02-29', '2028-02-29');

    expect(range.end.getTime() - range.start.getTime()).toBe(86_400_000);
  });

  it.each([
    ['2026-02-29', '2026-03-01'],
    ['2026-13-01', '2026-13-02'],
    ['2026-1-1', '2026-01-02'],
    ['', '2026-01-02'],
    ['1999-12-31', '2000-01-01'],
    ['2026-03-02', '2026-03-01'],
    ['2023-01-01', '2026-01-01'],
  ])('rejects %s to %s', (from, to) => {
    expect(() => parseReportRange(from, to)).toThrow(BadRequestException);
  });
});

describe('previousRange', () => {
  it('compares a whole month with the whole month before', () => {
    expect(previous('2026-02-01', '2026-02-28')).toEqual([
      '2026-01-01',
      '2026-01-31',
    ]);
    expect(previous('2026-03-01', '2026-03-31')).toEqual([
      '2026-02-01',
      '2026-02-28',
    ]);
  });

  it('compares a month to date with the same days of last month', () => {
    expect(previous('2026-12-01', '2026-12-14')).toEqual([
      '2026-11-01',
      '2026-11-14',
    ]);
    expect(previous('2026-03-01', '2026-03-30')).toEqual([
      '2026-02-01',
      '2026-02-28',
    ]);
  });

  it('crosses the year for a quarter and a financial year', () => {
    expect(previous('2027-01-01', '2027-03-31')).toEqual([
      '2026-10-01',
      '2026-12-31',
    ]);
    expect(previous('2026-04-01', '2027-03-31')).toEqual([
      '2025-04-01',
      '2026-03-31',
    ]);
  });

  it('uses the span just before for any other range', () => {
    expect(previous('2026-11-10', '2026-11-16')).toEqual([
      '2026-11-03',
      '2026-11-09',
    ]);
  });
});

describe('trendWindow', () => {
  it('lists twelve whole months ending with the current one', () => {
    const trend = trendWindow(new Date('2026-02-10T06:00:00.000Z'));

    expect(trend.months).toHaveLength(12);
    expect(trend.months[0]).toBe('2025-03');
    expect(trend.months[11]).toBe('2026-02');
    expect(trend.start.toISOString()).toBe('2025-02-28T18:30:00.000Z');
    expect(trend.end.toISOString()).toBe('2026-02-28T18:30:00.000Z');
  });

  it('takes the current month from India, not from UTC', () => {
    const trend = trendWindow(new Date('2026-11-30T18:30:00.000Z'));

    expect(trend.months[11]).toBe('2026-12');
  });
});
