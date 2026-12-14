import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { RedisConnectionRegistry } from '../redis/redis-connection.registry';
import { errorMessage } from '../redis/redis-log';
import { RedisSettings } from '../redis/redis.settings';
import {
  ACCOUNTING_FRESH_MS,
  ACCOUNTING_LOCK_SEC,
  ACCOUNTING_POLL_ATTEMPTS,
  ACCOUNTING_POLL_MS,
  ACCOUNTING_TTL_SEC,
} from './accounting.constants';

export type Snapshot<T> = T & { computedAt: string; freshUntil: string };

export type RedisProvider = () => Promise<Redis | null>;

export interface SnapshotCacheOptions {
  key: string;
  lockKey: string;
  redis: RedisProvider;
  logger: Logger;
  /** Rejects a stored copy whose shape no longer matches. */
  isValid: (value: Record<string, unknown>) => boolean;
  busyMessage: string;
}

/** One lazily opened command connection. A failed connect disables Redis. */
export function redisProvider(
  settings: RedisSettings,
  registry: RedisConnectionRegistry,
  logger: Logger,
): RedisProvider {
  let clientPromise: Promise<Redis | null> | null = null;

  const connect = async (): Promise<Redis | null> => {
    try {
      const client = registry.create('command');
      if (client.status === 'wait') {
        await client.connect();
      }
      return client;
    } catch (error) {
      logger.warn(
        `Accounting snapshot Redis is unavailable: ${errorMessage(error)}`,
      );
      clientPromise = Promise.resolve(null);
      return null;
    }
  };

  return () => {
    if (!settings.enabled) {
      return Promise.resolve(null);
    }
    if (!clientPromise) {
      clientPromise = connect();
    }
    return clientPromise;
  };
}

/**
 * One snapshot per hour, shared across API instances when Redis is configured.
 * A stale copy is returned immediately while a single refresh runs.
 * Redis blips fall back to the in-process copy instead of failing the page.
 */
export class SnapshotCache<T extends object> {
  private memory: Snapshot<T> | null = null;
  private rememberedAt = 0;
  private missWait: Promise<Snapshot<T>> | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly options: SnapshotCacheOptions) {}

  async get(compute: () => Promise<T>): Promise<Snapshot<T>> {
    const cached = await this.read();
    if (cached && this.isFresh(cached)) {
      return cached;
    }
    if (cached) {
      this.scheduleRefresh(compute);
      return cached;
    }
    if (!this.missWait) {
      this.missWait = this.computeWithLock(compute).finally(() => {
        this.missWait = null;
      });
    }
    return this.missWait;
  }

  /**
   * Recomputes now, unless the copy is younger than `minAgeMs` or another
   * instance is already computing it.
   */
  async refresh(
    compute: () => Promise<T>,
    minAgeMs: number,
  ): Promise<Snapshot<T>> {
    const cached = await this.read();
    if (!cached) {
      return this.get(compute);
    }
    if (Date.now() - Date.parse(cached.computedAt) < minAgeMs) {
      return cached;
    }
    const token = await this.tryLock();
    if (!token) {
      return cached;
    }
    return this.computeAndStore(compute, token);
  }

  private scheduleRefresh(compute: () => Promise<T>) {
    if (this.refreshing || this.missWait) {
      return;
    }
    this.refreshing = this.refreshInBackground(compute)
      .catch((error: unknown) => {
        this.options.logger.warn(
          `Accounting snapshot refresh failed: ${errorMessage(error)}`,
        );
      })
      .finally(() => {
        this.refreshing = null;
      });
  }

  private async refreshInBackground(compute: () => Promise<T>): Promise<void> {
    const token = await this.tryLock();
    if (!token) {
      return;
    }
    await this.computeAndStore(compute, token);
  }

  private async computeWithLock(
    compute: () => Promise<T>,
  ): Promise<Snapshot<T>> {
    const token = await this.tryLock();
    if (!token) {
      const waited = await this.poll();
      if (waited) {
        return waited;
      }
      throw new ServiceUnavailableException(this.options.busyMessage);
    }
    return this.computeAndStore(compute, token);
  }

  private async computeAndStore(
    compute: () => Promise<T>,
    token: string,
  ): Promise<Snapshot<T>> {
    try {
      const snapshot = this.stamp(await compute());
      await this.write(snapshot);
      return snapshot;
    } finally {
      await this.unlock(token);
    }
  }

  private stamp(body: T): Snapshot<T> {
    const computedAt = new Date();
    return {
      ...body,
      computedAt: computedAt.toISOString(),
      freshUntil: new Date(
        computedAt.getTime() + ACCOUNTING_FRESH_MS,
      ).toISOString(),
    };
  }

  private isFresh(snapshot: Snapshot<T>): boolean {
    return Date.parse(snapshot.freshUntil) > Date.now();
  }

  private async read(): Promise<Snapshot<T> | null> {
    const fromRedis = await this.readRedis();
    const fromMemory = this.readMemory();
    if (fromRedis && fromMemory) {
      return Date.parse(fromRedis.computedAt) >=
        Date.parse(fromMemory.computedAt)
        ? fromRedis
        : fromMemory;
    }
    if (fromRedis) {
      this.remember(fromRedis);
      return fromRedis;
    }
    return fromMemory;
  }

  private readMemory(): Snapshot<T> | null {
    if (!this.memory) {
      return null;
    }
    if (Date.now() - this.rememberedAt > ACCOUNTING_TTL_SEC * 1000) {
      this.memory = null;
      return null;
    }
    return this.memory;
  }

  private remember(snapshot: Snapshot<T>) {
    const computedAt = Date.parse(snapshot.computedAt);
    if (Number.isNaN(computedAt)) {
      return;
    }
    this.memory = snapshot;
    this.rememberedAt = computedAt;
  }

  private async write(snapshot: Snapshot<T>) {
    this.remember(snapshot);
    try {
      const client = await this.options.redis();
      if (!client) {
        return;
      }
      await client.set(
        this.options.key,
        JSON.stringify(snapshot),
        'EX',
        ACCOUNTING_TTL_SEC,
      );
    } catch (error) {
      this.options.logger.warn(
        `Accounting snapshot was kept in memory after Redis write failed: ${errorMessage(error)}`,
      );
    }
  }

  private async readRedis(): Promise<Snapshot<T> | null> {
    try {
      const client = await this.options.redis();
      if (!client) {
        return null;
      }
      const raw = await client.get(this.options.key);
      if (!raw) {
        return null;
      }
      return this.parse(raw);
    } catch (error) {
      this.options.logger.warn(
        `Accounting snapshot Redis read failed: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  private parse(raw: string): Snapshot<T> | null {
    try {
      const value = JSON.parse(raw) as Record<string, unknown> | null;
      if (
        !value ||
        typeof value.computedAt !== 'string' ||
        typeof value.freshUntil !== 'string' ||
        !this.options.isValid(value)
      ) {
        return null;
      }
      return value as unknown as Snapshot<T>;
    } catch {
      return null;
    }
  }

  private async tryLock(): Promise<string | null> {
    const token = randomUUID();
    try {
      const client = await this.options.redis();
      if (!client) {
        return token;
      }
      const result = await client.set(
        this.options.lockKey,
        token,
        'EX',
        ACCOUNTING_LOCK_SEC,
        'NX',
      );
      return result === 'OK' ? token : null;
    } catch (error) {
      this.options.logger.warn(
        `Accounting snapshot lock failed open: ${errorMessage(error)}`,
      );
      return token;
    }
  }

  private async unlock(token: string) {
    try {
      const client = await this.options.redis();
      if (!client) {
        return;
      }
      const current = await client.get(this.options.lockKey);
      if (current === token) {
        await client.del(this.options.lockKey);
      }
    } catch (error) {
      this.options.logger.warn(
        `Accounting snapshot unlock failed: ${errorMessage(error)}`,
      );
    }
  }

  private async poll(): Promise<Snapshot<T> | null> {
    for (let attempt = 0; attempt < ACCOUNTING_POLL_ATTEMPTS; attempt += 1) {
      const found = await this.read();
      if (found) {
        return found;
      }
      await new Promise(resolve => setTimeout(resolve, ACCOUNTING_POLL_MS));
    }
    return null;
  }
}
