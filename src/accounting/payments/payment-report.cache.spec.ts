import Redis from 'ioredis';
import { RedisConnectionRegistry } from '../../redis/redis-connection.registry';
import { RedisKeyBuilder } from '../../redis/redis-key.builder';
import { RedisSettings } from '../../redis/redis.settings';
import {
  PAYMENT_REPORT_MAX_RANGES,
  PaymentReportCache,
} from './payment-report.cache';
import { PaymentReportBody } from './payment-report.types';

const BODY = {
  totals: {},
  previous: {},
  checks: {},
  gst: {},
  products: [],
  trend: [],
} as unknown as PaymentReportBody;

const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };
const OCTOBER = { from: '2026-10-01', to: '2026-10-31' };

function fakeRedis() {
  const values = new Map<string, string>();
  return {
    values,
    status: 'ready',
    get: jest.fn(async (key: string) => values.get(key) ?? null),
    set: jest.fn(async (key: string, value: string, ...rest: unknown[]) => {
      if (rest.includes('NX') && values.has(key)) {
        return null;
      }
      values.set(key, value);
      return 'OK';
    }),
    del: jest.fn(async (key: string) => Number(values.delete(key))),
  };
}

function createCache(redis?: ReturnType<typeof fakeRedis>) {
  const settings = {
    enabled: Boolean(redis),
    keyPrefix: 'ezprep',
  } as RedisSettings;
  const create = jest.fn(() => redis as unknown as Redis);
  const cache = new PaymentReportCache(
    settings,
    { create } as unknown as RedisConnectionRegistry,
    new RedisKeyBuilder({ ...settings, enabled: true }),
  );
  return { cache, create };
}

describe('PaymentReportCache', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-01T00:00:00.000Z') });
  });
  afterEach(() => jest.useRealTimers());

  const later = (minutes: number) =>
    jest.setSystemTime(Date.now() + minutes * 60_000);

  it('keeps each range apart and shares one Redis connection', async () => {
    const redis = fakeRedis();
    const { cache, create } = createCache(redis);
    const compute = jest.fn().mockResolvedValue(BODY);

    await cache.get(NOVEMBER, compute);
    await cache.get(NOVEMBER, compute);
    await cache.get(OCTOBER, compute);

    expect(compute).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(1);
    expect([...redis.values.keys()]).toEqual([
      'ezprep:cache:accounting:payments:2026-11-01_2026-11-30',
      'ezprep:cache:accounting:payments:2026-10-01_2026-10-31',
    ]);
  });

  it('serves a stale report at once and refreshes it behind', async () => {
    const { cache } = createCache();
    const compute = jest.fn().mockResolvedValue(BODY);

    const first = await cache.get(NOVEMBER, compute);
    later(90);
    const stale = await cache.get(NOVEMBER, compute);
    await jest.advanceTimersByTimeAsync(0);
    const fresh = await cache.get(NOVEMBER, compute);

    expect(stale.computedAt).toBe(first.computedAt);
    expect(fresh.computedAt).not.toBe(first.computedAt);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('recalculates on refresh, but not within a minute of the last one', async () => {
    const { cache } = createCache(fakeRedis());
    const compute = jest.fn().mockResolvedValue(BODY);

    const first = await cache.get(NOVEMBER, compute);
    const tooSoon = await cache.get(NOVEMBER, compute, true);
    later(2);
    const refreshed = await cache.get(NOVEMBER, compute, true);

    expect(tooSoon.computedAt).toBe(first.computedAt);
    expect(refreshed.computedAt).toBe('2026-12-01T00:02:00.000Z');
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('computes once when a refresh is the first request', async () => {
    const { cache } = createCache();
    const compute = jest.fn().mockResolvedValue(BODY);

    await cache.get(NOVEMBER, compute, true);

    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('keeps the old copy when another instance holds the lock', async () => {
    const redis = fakeRedis();
    const { cache } = createCache(redis);
    const compute = jest.fn().mockResolvedValue(BODY);
    const first = await cache.get(NOVEMBER, compute);
    redis.values.set(
      'ezprep:cache:accounting:payments-lock:2026-11-01_2026-11-30',
      'held',
    );
    later(2);

    const result = await cache.get(NOVEMBER, compute, true);

    expect(result.computedAt).toBe(first.computedAt);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('forgets the least recently used range past the limit', async () => {
    const { cache } = createCache();
    const compute = jest.fn().mockResolvedValue(BODY);
    const day = (n: number) => {
      const value = `2026-01-${String(n).padStart(2, '0')}`;
      return { from: value, to: value };
    };

    for (let n = 1; n <= PAYMENT_REPORT_MAX_RANGES; n += 1) {
      await cache.get(day(n), compute);
    }
    await cache.get(day(1), compute);
    await cache.get(day(PAYMENT_REPORT_MAX_RANGES + 1), compute);
    compute.mockClear();

    await cache.get(day(1), compute);
    expect(compute).not.toHaveBeenCalled();
    await cache.get(day(2), compute);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(cache.size).toBe(PAYMENT_REPORT_MAX_RANGES);
  });
});
