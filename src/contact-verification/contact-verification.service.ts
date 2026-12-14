import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { isValidPhoneNumber } from 'libphonenumber-js';
import { Msg91Service } from '../auth/services/msg91.service';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { UsersService } from '../users/users.service';

/** Adds a proven email or phone number to a signed-in account. */
@Injectable()
export class ContactVerificationService {
  private readonly logger = new Logger(ContactVerificationService.name);

  constructor(
    private readonly msg91: Msg91Service,
    private readonly users: UsersService,
  ) {}

  async verifyPhone(
    userId: string,
    accessToken: string,
  ): Promise<UserResponseDto> {
    const phoneNumber = await this.provenByMsg91('Mobile', () =>
      this.msg91.verifyAccessToken(accessToken),
    );

    if (!isValidPhoneNumber(phoneNumber)) {
      throw otpRejected('That mobile number is not valid.');
    }

    return this.users.setVerifiedPhone(userId, phoneNumber);
  }

  async verifyEmail(
    userId: string,
    accessToken: string,
  ): Promise<UserResponseDto> {
    const email = await this.provenByMsg91('Email', () =>
      this.msg91.verifyEmailAccessToken(accessToken),
    );

    return this.users.setVerifiedEmail(userId, email);
  }

  private async provenByMsg91(
    channel: 'Mobile' | 'Email',
    verify: () => Promise<string>,
  ): Promise<string> {
    try {
      return await verify();
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500) {
        throw otpRejected(
          'We could not verify that code. It may have expired, so please request a new one.',
        );
      }
      this.logger.error(
        `MSG91 ${channel.toLowerCase()} verification unavailable: ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(
        `${channel} verification is temporarily unavailable. Please try again shortly.`,
      );
    }
  }
}

/** Never 401: the web client treats 401 as an expired session. */
function otpRejected(message: string): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    error: 'OTP_VERIFICATION_FAILED',
    message,
  });
}
