/* eslint-disable prettier/prettier */
import { Injectable, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Msg91Reply {
  type?: unknown;
  message?: unknown;
  mobile?: unknown;
  email?: unknown;
  data?: { mobile?: unknown; email?: unknown; identifier?: unknown };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * The verified identifier from a verifyAccessToken reply, in any of the shapes
 * MSG91 has been seen to use. `message` only counts on a success reply, so an
 * error message is never mistaken for an identifier.
 */
function pickIdentifier(data: unknown): string | null {
  if (typeof data === 'string') {
    return nonEmptyString(data);
  }
  if (!data || typeof data !== 'object') {
    return null;
  }

  const reply = data as Msg91Reply;
  if (reply.type === 'success') {
    const fromSuccess =
      nonEmptyString(reply.data?.mobile) ??
      nonEmptyString(reply.data?.email) ??
      nonEmptyString(reply.data?.identifier) ??
      nonEmptyString(reply.message);
    if (fromSuccess) {
      return fromSuccess;
    }
  }
  return nonEmptyString(reply.mobile) ?? nonEmptyString(reply.email);
}

@Injectable()
export class Msg91Service {
  private readonly logger = new Logger(Msg91Service.name);
  private readonly msg91ApiUrl =
    'https://control.msg91.com/api/v5/widget/verifyAccessToken';
  private readonly authKey: string;

  constructor(private configService: ConfigService) {
    this.authKey = this.configService.get<string>('MSG91_AUTH_KEY');
    if (!this.authKey) {
      this.logger.error('MSG91_AUTH_KEY is not configured');
      throw new Error('MSG91_AUTH_KEY is required');
    }
  }

  /**
   * Verify an access token from a MOBILE OTP and return the verified number.
   * @param accessToken - Token received from the MSG91 widget after OTP verification
   * @returns The verified phone number, prefixed with "+"
   * @throws HttpException 401 when the token is invalid or did not verify a phone
   */
  async verifyAccessToken(accessToken: string): Promise<string> {
    return this.wrapVerification(async () => {
      const phoneNumber = (
        await this.fetchVerifiedIdentifier(accessToken)
      ).trim();

      // An email-OTP token must never be read as a phone number (it would
      // otherwise become "+you@example.com").
      if (phoneNumber.length < 10 || phoneNumber.includes('@')) {
        this.logger.warn('MSG91 token did not verify a phone number');
        throw new HttpException(
          'Invalid phone number received',
          HttpStatus.UNAUTHORIZED,
        );
      }

      this.logger.log('Access token verified successfully for a phone number');
      return phoneNumber.startsWith('+') ? phoneNumber : `+${phoneNumber}`;
    });
  }

  /**
   * Verify an access token from an EMAIL OTP and return the verified address,
   * trimmed and lowercased. The address comes from MSG91, never the client.
   * @throws HttpException 401 when the token is invalid or did not verify an email
   */
  async verifyEmailAccessToken(accessToken: string): Promise<string> {
    return this.wrapVerification(async () => {
      const email = (await this.fetchVerifiedIdentifier(accessToken))
        .trim()
        .toLowerCase();

      if (!EMAIL_PATTERN.test(email)) {
        this.logger.warn('MSG91 token did not verify an email address');
        throw new HttpException(
          'Invalid or expired access token',
          HttpStatus.UNAUTHORIZED,
        );
      }

      this.logger.log('Access token verified successfully for an email');
      return email;
    });
  }

  /** Keeps HTTP errors and turns anything unexpected into a 500. */
  private async wrapVerification(
    verify: () => Promise<string>,
  ): Promise<string> {
    try {
      return await verify();
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      this.logger.error(
        'Unexpected error during MSG91 token verification:',
        error.message,
      );
      throw new HttpException(
        'Failed to verify access token',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Call MSG91 verifyAccessToken and return the verified identifier (a phone
   * number or an email address) as MSG91 reports it. The reply is personal
   * data, so it is never logged.
   */
  private async fetchVerifiedIdentifier(accessToken: string): Promise<string> {
    this.logger.log('Verifying access token with MSG91...');

    const response = await fetch(this.msg91ApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        authkey: this.authKey,
        'access-token': accessToken,
      }),
    });

    if (!response.ok) {
      this.logger.error(
        `MSG91 API request failed with status: ${response.status}`,
      );
      throw new HttpException(
        'Failed to verify access token with MSG91',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const responseText = await response.text();

    let data: unknown;
    try {
      data = JSON.parse(responseText);
    } catch {
      // Not JSON: MSG91 replied with the identifier itself.
      data = responseText;
    }

    const identifier = pickIdentifier(data);
    if (!identifier) {
      this.logger.warn(
        'MSG91 token verification failed - invalid response format',
      );
      throw new HttpException(
        'Invalid or expired access token',
        HttpStatus.UNAUTHORIZED,
      );
    }
    return identifier;
  }

  /**
   * Format phone number to ensure consistency
   * @param phone - Phone number to format
   * @returns Formatted phone number with country code
   */
  private formatPhoneNumber(phone: string): string {
    // Remove all non-digit characters except +
    let cleaned = phone.replace(/[^\d+]/g, '');

    // Ensure it starts with + if it doesn't already
    if (!cleaned.startsWith('+')) {
      cleaned = '+' + cleaned;
    }

    return cleaned;
  }
}
