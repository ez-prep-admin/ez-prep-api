import { CallHandler, ExecutionContext, Logger } from '@nestjs/common';
import { of, throwError, firstValueFrom } from 'rxjs';
import { LoggingInterceptor } from './logging.interceptor';

describe('LoggingInterceptor', () => {
  let interceptor: LoggingInterceptor;
  const request = {
    method: 'GET',
    url: '/health',
    ip: '127.0.0.1',
    get: jest.fn().mockReturnValue('jest-agent'),
  };
  const response = {
    statusCode: 200,
    get: jest.fn().mockReturnValue('12'),
  };
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;

  beforeEach(() => {
    interceptor = new LoggingInterceptor();
    jest.clearAllMocks();
    request.get.mockReturnValue('jest-agent');
    response.get.mockReturnValue('12');
  });

  it('should log successful requests', async () => {
    const next = { handle: () => of('payload') } as CallHandler;

    await expect(
      firstValueFrom(interceptor.intercept(context, next)),
    ).resolves.toBe('payload');
  });

  it('should keep answer saving out of the success log', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    const next = { handle: () => of('ok') } as CallHandler;
    const original = { method: request.method, url: request.url };
    Object.assign(request, {
      method: 'PATCH',
      url: '/api/v1/mock-test-attempts/abc/answer',
    });

    await firstValueFrom(interceptor.intercept(context, next));

    expect(log).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
    Object.assign(request, original);
    log.mockRestore();
    debug.mockRestore();
  });

  it('should default missing user-agent and content-length', async () => {
    request.get.mockReturnValue(undefined);
    response.get.mockReturnValue(undefined);
    const next = { handle: () => of('ok') } as CallHandler;

    await expect(
      firstValueFrom(interceptor.intercept(context, next)),
    ).resolves.toBe('ok');
  });

  it('should leave failures to the exception filter and rethrow', async () => {
    const err = new Error('failed');
    const next = { handle: () => throwError(() => err) } as CallHandler;

    await expect(
      firstValueFrom(interceptor.intercept(context, next)),
    ).rejects.toBe(err);
  });
});
