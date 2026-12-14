import { Test, TestingModule } from '@nestjs/testing';
import { HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Msg91Service } from './msg91.service';

describe('Msg91Service', () => {
  const mockFetch = jest.fn();

  beforeEach(() => {
    global.fetch = mockFetch as unknown as typeof fetch;
    mockFetch.mockReset();
  });

  async function createService(authKey: string | undefined = 'test-auth-key') {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        Msg91Service,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'MSG91_AUTH_KEY' ? authKey : undefined,
            ),
          },
        },
      ],
    }).compile();
    return module.get(Msg91Service);
  }

  it('throws when MSG91_AUTH_KEY is missing', async () => {
    await expect(createService('')).rejects.toThrow(
      'MSG91_AUTH_KEY is required',
    );
  });

  describe('verifyAccessToken', () => {
    it('parses JSON success with data.mobile and prefixes plus', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({
        ok: true,
        text: async () =>
          JSON.stringify({ type: 'success', data: { mobile: '919876543210' } }),
      });
      await expect(service.verifyAccessToken('tok')).resolves.toBe(
        '+919876543210',
      );
    });

    it('uses message field and keeps existing plus', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({
        ok: true,
        text: async () =>
          JSON.stringify({ type: 'success', message: '+911234567890' }),
      });
      await expect(service.verifyAccessToken('tok')).resolves.toBe(
        '+911234567890',
      );
    });

    it('uses top-level mobile field', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ mobile: '911112223333' }),
      });
      await expect(service.verifyAccessToken('tok')).resolves.toBe(
        '+911112223333',
      );
    });

    it('treats non-JSON body as phone number', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({
        ok: true,
        text: async () => '+919999888877',
      });
      await expect(service.verifyAccessToken('tok')).resolves.toBe(
        '+919999888877',
      );
    });

    it('throws UNAUTHORIZED for invalid JSON shape', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ type: 'error' }),
      });
      await expect(service.verifyAccessToken('tok')).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
      });
    });

    it('throws UNAUTHORIZED for short phone numbers', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ type: 'success', message: '123' }),
      });
      await expect(service.verifyAccessToken('tok')).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
      });
    });

    it('throws INTERNAL_SERVER_ERROR when HTTP status is not ok', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({ ok: false, status: 500 });
      await expect(service.verifyAccessToken('tok')).rejects.toBeInstanceOf(
        HttpException,
      );
    });

    it('wraps unexpected fetch errors', async () => {
      const service = await createService();
      mockFetch.mockRejectedValue(new Error('network'));
      await expect(service.verifyAccessToken('tok')).rejects.toMatchObject({
        status: HttpStatus.INTERNAL_SERVER_ERROR,
      });
    });
  });

  const reply = (body: unknown) =>
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () =>
        typeof body === 'string' ? body : JSON.stringify(body),
    });

  describe('phone path', () => {
    it.each([
      ['message field', { type: 'success', message: 'me@example.com' }],
      ['data.email', { type: 'success', data: { email: 'me@example.com' } }],
      ['plain text', 'me@example.com'],
    ])('rejects an email token (%s)', async (_label, body) => {
      const service = await createService();
      reply(body);

      await expect(service.verifyAccessToken('tok')).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
      });
    });

    it('prefers data.mobile over the message text', async () => {
      const service = await createService();
      reply({
        type: 'success',
        message: 'OTP verified successfully',
        data: { mobile: '919876543210' },
      });

      await expect(service.verifyAccessToken('tok')).resolves.toBe(
        '+919876543210',
      );
    });
  });

  describe('verifyEmailAccessToken', () => {
    it.each([
      ['message', { type: 'success', message: 'Me@Example.com' }],
      ['data.email', { type: 'success', data: { email: 'me@example.com' } }],
      [
        'data.identifier',
        { type: 'success', data: { identifier: 'me@example.com' } },
      ],
      ['top-level email', { email: 'me@example.com' }],
      ['plain text', ' me@example.com '],
    ])('reads the address from %s, lowercased', async (_label, body) => {
      const service = await createService();
      reply(body);

      await expect(service.verifyEmailAccessToken('tok')).resolves.toBe(
        'me@example.com',
      );
    });

    it.each([
      ['a phone token', { type: 'success', message: '919876543210' }],
      ['an error reply', { type: 'error', message: 'me@example.com' }],
      ['an empty body', ''],
      ['JSON null', 'null'],
    ])('rejects %s', async (_label, body) => {
      const service = await createService();
      reply(body);

      await expect(service.verifyEmailAccessToken('tok')).rejects.toMatchObject(
        { status: HttpStatus.UNAUTHORIZED },
      );
    });

    it('reports an unreachable provider as a server error', async () => {
      const service = await createService();
      mockFetch.mockResolvedValue({ ok: false, status: 502 });
      await expect(service.verifyEmailAccessToken('tok')).rejects.toMatchObject(
        { status: HttpStatus.INTERNAL_SERVER_ERROR },
      );

      mockFetch.mockRejectedValue(new Error('network'));
      await expect(service.verifyEmailAccessToken('tok')).rejects.toMatchObject(
        { status: HttpStatus.INTERNAL_SERVER_ERROR },
      );
    });
  });
});
