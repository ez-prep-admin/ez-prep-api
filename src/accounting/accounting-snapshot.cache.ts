import { Inject, Injectable, Logger } from '@nestjs/common';
import { REDIS_SETTINGS } from '../redis/redis.constants';
import { RedisConnectionRegistry } from '../redis/redis-connection.registry';
import { RedisKeyBuilder } from '../redis/redis-key.builder';
import { RedisSettings } from '../redis/redis.settings';
import { AccountingOverview, AccountingOverviewBody } from './accounting.types';
import { redisProvider, SnapshotCache } from './snapshot-cache';

/** The hourly overview snapshot. See SnapshotCache for the refresh rules. */
@Injectable()
export class AccountingSnapshotCache {
  private readonly snapshots: SnapshotCache<AccountingOverviewBody>;

  constructor(
    @Inject(REDIS_SETTINGS) settings: RedisSettings,
    registry: RedisConnectionRegistry,
    keys: RedisKeyBuilder,
  ) {
    const logger = new Logger(AccountingSnapshotCache.name);
    this.snapshots = new SnapshotCache<AccountingOverviewBody>({
      key: keys.key('cache', 'accounting', 'overview'),
      lockKey: keys.key('cache', 'accounting', 'overview-lock'),
      redis: redisProvider(settings, registry, logger),
      logger,
      isValid: value =>
        Boolean(
          value.people &&
            value.entitlements &&
            value.orders &&
            value.catalog &&
            value.money,
        ),
      busyMessage:
        'Accounting overview is being calculated. Try again shortly.',
    });
  }

  get(
    compute: () => Promise<AccountingOverviewBody>,
  ): Promise<AccountingOverview> {
    return this.snapshots.get(compute);
  }
}
