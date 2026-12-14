import {
  BadRequestException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ContactVerificationService } from './contact-verification.service';

describe('ContactVerificationService', () => {
  const msg91 = {
    verifyAccessToken: jest.fn(),
    verifyEmailAccessToken: jest.fn(),
  };
  const users = {
    setVerifiedPhone: jest.fn(),
    setVerifiedEmail: jest.fn(),
  };
  const service = new ContactVerificationService(
    msg91 as never,
    users as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('attaches the number MSG91 reports', async () => {
    msg91.verifyAccessToken.mockResolvedValue('+919876543210');

    await service.verifyPhone('user-1', 'tok');

    expect(msg91.verifyAccessToken).toHaveBeenCalledWith('tok');
    expect(users.setVerifiedPhone).toHaveBeenCalledWith(
      'user-1',
      '+919876543210',
    );
  });

  it('attaches the email MSG91 reports', async () => {
    msg91.verifyEmailAccessToken.mockResolvedValue('me@example.com');

    await service.verifyEmail('user-1', 'tok');

    expect(users.setVerifiedEmail).toHaveBeenCalledWith(
      'user-1',
      'me@example.com',
    );
  });

  it('refuses an invalid number', async () => {
    msg91.verifyAccessToken.mockResolvedValue('+1234567890123');

    await expect(service.verifyPhone('user-1', 'tok')).rejects.toThrow(
      BadRequestException,
    );
    expect(users.setVerifiedPhone).not.toHaveBeenCalled();
  });

  describe.each([
    ['phone', msg91.verifyAccessToken, () => service.verifyPhone('u', 't')],
    [
      'email',
      msg91.verifyEmailAccessToken,
      () => service.verifyEmail('u', 't'),
    ],
  ])('%s failures', (_kind, provider, verify) => {
    it('turns a rejected code into 400, never 401', async () => {
      provider.mockRejectedValue(
        new HttpException('bad', HttpStatus.UNAUTHORIZED),
      );

      await expect(verify()).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        response: { error: 'OTP_VERIFICATION_FAILED' },
      });
    });

    it('turns a provider outage into 503', async () => {
      provider.mockRejectedValue(
        new HttpException('down', HttpStatus.INTERNAL_SERVER_ERROR),
      );

      await expect(verify()).rejects.toThrow(ServiceUnavailableException);
      expect(users.setVerifiedPhone).not.toHaveBeenCalled();
      expect(users.setVerifiedEmail).not.toHaveBeenCalled();
    });
  });
});
