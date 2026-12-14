import { Inject, Injectable, Logger } from '@nestjs/common';
import { REDIS_SETTINGS } from '../../redis/redis.constants';
import { RedisConnectionRegistry } from '../../redis/redis-connection.registry';
import { RedisKeyBuilder } from '../../redis/redis-key.builder';
import { RedisSettings } from '../../redis/redis.settings';
import { redisProvider, RedisProvider, SnapshotCache } from '../snapshot-cache';
import { PaymentReport, PaymentReportBody } from './payment-report.types';

/** Ranges kept in process memory. Redis expires its own copies. */
export const PAYMENT_REPORT_MAX_RANGES = 24;

/** A forced refresh reuses a copy younger than this. */
export const PAYMENT_REPORT_MIN_REFRESH_MS = 60 * 1000;

@Injectable()
export class PaymentReportCache {
  private readonly logger = new Logger(PaymentReportCache.name);
  private readonly redis: RedisProvider;
  private readonly ranges = new Map<string, SnapshotCache<PaymentReportBody>>();

  constructor(
    @Inject(REDIS_SETTINGS) settings: RedisSettings,
    registry: RedisConnectionRegistry,
    private readonly keys: RedisKeyBuilder,
  ) {
    this.redis = redisProvider(settings, registry, this.logger);
  }

  get(
    range: { from: string; to: string },
    compute: () => Promise<PaymentReportBody>,
    forceRefresh = false,
  ): Promise<PaymentReport> {
    const snapshots = this.forRange(`${range.from}_${range.to}`);
    return forceRefresh
      ? snapshots.refresh(compute, PAYMENT_REPORT_MIN_REFRESH_MS)
      : snapshots.get(compute);
  }

  get size(): number {
    return this.ranges.size;
  }

  private forRange(range: string): SnapshotCache<PaymentReportBody> {
    let snapshots = this.ranges.get(range);
    if (snapshots) {
      // Re-insert so the map stays ordered from least to most recently used.
      this.ranges.delete(range);
    } else {
      snapshots = new SnapshotCache<PaymentReportBody>({
        key: this.keys.key('cache', 'accounting', 'payments', range),
        lockKey: this.keys.key('cache', 'accounting', 'payments-lock', range),
        redis: this.redis,
        logger: this.logger,
        isValid: value =>
          Boolean(
            value.totals &&
              value.previous &&
              value.checks &&
              value.gst &&
              value.products &&
              value.trend,
          ),
        busyMessage: 'Payments report is being calculated. Try again shortly.',
      });
    }
    this.ranges.set(range, snapshots);
    if (this.ranges.size > PAYMENT_REPORT_MAX_RANGES) {
      const oldest = this.ranges.keys().next().value as string;
      this.ranges.delete(oldest);
    }
    return snapshots;
  }
}
