import {
  buildObserveRuntimeOptions,
  observeEnabled,
  shouldIgnoreObserveHttp,
  shouldSkipObserveInstrumentation,
} from './observe.policy';

const enabledEnv = {
  NODE_ENV: 'production',
  OBSERVE_APP_KEY: 'app-key',
  OBSERVE_APP_SECRET: 'app-secret',
  INSTANCE_ID: 'ezprep',
} as NodeJS.ProcessEnv;

describe('NestJS Observe send policy', () => {
  it('does not forward application logs', () => {
    const options = buildObserveRuntimeOptions(enabledEnv);
    expect(options).toMatchObject({
      forwardLogs: false,
      captureBody: false,
      serviceId: 'ezprep',
      appKey: 'app-key',
    });
  });

  it('stays off without credentials, in tests, and on whitespace secrets', () => {
    expect(
      observeEnabled({
        NODE_ENV: 'production',
        OBSERVE_APP_KEY: '  ',
        OBSERVE_APP_SECRET: 'secret',
      }),
    ).toBe(false);
    expect(
      observeEnabled({
        NODE_ENV: 'test',
        OBSERVE_APP_KEY: 'key',
        OBSERVE_APP_SECRET: 'secret',
      }),
    ).toBe(false);
    expect(
      observeEnabled({
        NODE_ENV: 'production',
        JEST_WORKER_ID: '1',
        OBSERVE_APP_KEY: 'key',
        OBSERVE_APP_SECRET: 'secret',
      }),
    ).toBe(false);
    expect(buildObserveRuntimeOptions({ NODE_ENV: 'production' })).toBeNull();
  });

  it('ignores probes and keeps application routes', () => {
    expect(
      shouldIgnoreObserveHttp({ url: '/api/v1/health', method: 'GET' }),
    ).toBe(true);
    expect(
      shouldIgnoreObserveHttp({ url: '/api/v1/health?ready=1', method: 'GET' }),
    ).toBe(true);
    expect(shouldIgnoreObserveHttp({ url: '/api/docs/', method: 'GET' })).toBe(
      true,
    );
    expect(
      shouldIgnoreObserveHttp({
        url: '/api/docs/swagger-ui.css',
        method: 'GET',
      }),
    ).toBe(true);
    expect(
      shouldIgnoreObserveHttp({ url: '/favicon.ico', method: 'GET' }),
    ).toBe(true);
    expect(
      shouldIgnoreObserveHttp({ url: '/api/v1/auth/login', method: 'POST' }),
    ).toBe(false);
    expect(
      shouldIgnoreObserveHttp({ url: '/api/v1/mock-tests', method: 'GET' }),
    ).toBe(false);
    expect(shouldIgnoreObserveHttp({})).toBe(false);
  });

  it('traces controllers only', () => {
    class LoggingInterceptor {}
    class ImportService {}
    class ImportController {}
    expect(shouldSkipObserveInstrumentation(new LoggingInterceptor())).toBe(
      true,
    );
    expect(shouldSkipObserveInstrumentation(new ImportService())).toBe(true);
    expect(shouldSkipObserveInstrumentation(new ImportController())).toBe(
      false,
    );
    expect(shouldSkipObserveInstrumentation(() => undefined)).toBe(true);
    expect(shouldSkipObserveInstrumentation(null)).toBe(false);
    expect(shouldSkipObserveInstrumentation('LoggingInterceptor')).toBe(false);
    expect(shouldSkipObserveInstrumentation(Object.create(null))).toBe(true);
  });

  it('ignores preflights, non-API URLs and answer saving', () => {
    for (const req of [
      { url: '/api/v1/mock-tests', method: 'OPTIONS' },
      { url: '/wp-login.php', method: 'GET' },
      { url: '/', method: 'GET' },
      { url: '/api/v1/mock-test-attempts/abc/answer', method: 'PATCH' },
    ]) {
      expect(shouldIgnoreObserveHttp(req)).toBe(true);
    }
    for (const req of [
      { url: '/api/v1', method: 'GET' },
      { url: '/api/v1/mock-test-attempts/abc/submit', method: 'POST' },
      { url: '/api/v1/webhooks/payments/razorpay', method: 'POST' },
    ]) {
      expect(shouldIgnoreObserveHttp(req)).toBe(false);
    }
  });

  it('includes an optional release marker when one is set', () => {
    expect(
      buildObserveRuntimeOptions({
        ...enabledEnv,
        OBSERVE_SERVICE_VERSION: 'abc123',
      })?.serviceVersion,
    ).toBe('abc123');
  });
});
