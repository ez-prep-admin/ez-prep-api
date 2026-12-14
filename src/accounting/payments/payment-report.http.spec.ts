import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { RedisConnectionRegistry } from '../../redis/redis-connection.registry';
import { RedisKeyBuilder } from '../../redis/redis-key.builder';
import { REDIS_SETTINGS } from '../../redis/redis.constants';
import { AccountingModule } from '../accounting.module';

const settings = { enabled: false, keyPrefix: 'ezprep' };

@Global()
@Module({
  providers: [
    { provide: REDIS_SETTINGS, useValue: settings },
    { provide: RedisConnectionRegistry, useValue: {} },
    {
      provide: RedisKeyBuilder,
      useValue: new RedisKeyBuilder(settings as never),
    },
  ],
  exports: [REDIS_SETTINGS, RedisConnectionRegistry, RedisKeyBuilder],
})
class NoRedisModule {}

/** The real module over a real database, so wiring and routes are proven. */
describe('Accounting routes', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    const module = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getUri()),
        NoRedisModule,
        AccountingModule,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/admin/accounting`;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  const get = async (path: string) => {
    const response = await fetch(`${base}${path}`);
    return { status: response.status, body: await response.json() };
  };

  it('still serves the overview and paid users', async () => {
    const overview = await get('/overview');
    const paid = await get('/paid-users-by-product');

    expect(overview.status).toBe(200);
    expect(overview.body.data.money.invoicesIssued).toBe(0);
    expect(overview.body.data.computedAt).toEqual(expect.any(String));
    expect(paid.body.data).toEqual({ paidUsers: 0, products: [] });
  });

  it('serves the payments summary', async () => {
    const { status, body } = await get(
      '/payments/summary?from=2026-11-01&to=2026-11-30&refresh=true',
    );

    expect(status).toBe(200);
    expect(body.data.totals.collectedPaise).toBe(0);
    expect(body.data.trend).toHaveLength(12);
  });

  it('serves paginated transactions', async () => {
    const { status, body } = await get(
      '/payments/transactions?from=2026-11-01&to=2026-11-30&type=refunds&page=2&limit=50',
    );

    expect(status).toBe(200);
    expect(body).toMatchObject({
      data: [],
      pagination: { total: 0, page: 2, limit: 50, totalPages: 0 },
    });
  });

  it.each([
    '/payments/summary',
    '/payments/summary?from=2026-02-30&to=2026-03-01',
    '/payments/summary?from=2026-11-30&to=2026-11-01',
    '/payments/transactions?from=2026-11-01&to=2026-11-30&limit=5000',
  ])('rejects %s', async path => {
    expect((await get(path)).status).toBe(400);
  });
});
