import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { ContactVerificationService } from './contact-verification.service';
import { VerifyContactDto } from './dto/verify-contact.dto';

@ApiTags('users')
@ApiBearerAuth('JWT-auth')
@Controller('users/me')
@UseGuards(JwtAuthGuard)
export class ContactVerificationController {
  constructor(private readonly contacts: ContactVerificationService) {}

  @Post('phone/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Verify and attach a mobile number',
    description:
      'Takes the access token from the MSG91 OTP widget, verifies it with MSG91 and attaches the verified number to the caller. The number is read from MSG91, never from the request.',
  })
  @ApiResponse({ status: 200, type: UserResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid or expired verification' })
  @ApiConflictResponse({
    description:
      'Number belongs to another account, or the account already has a different verified number',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  async verifyPhone(
    @GetUser() user: UserResponseDto,
    @Body() dto: VerifyContactDto,
  ): Promise<{ message: string; data: UserResponseDto }> {
    const data = await this.contacts.verifyPhone(user.id, dto.accessToken);
    return { message: 'Mobile number verified', data };
  }

  @Post('email/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Verify and attach an email address',
    description:
      'Takes the access token from the MSG91 OTP widget (email channel), verifies it with MSG91 and attaches the verified address to the caller. Not a sign-in method. The address is read from MSG91, never from the request.',
  })
  @ApiResponse({ status: 200, type: UserResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid or expired verification' })
  @ApiConflictResponse({
    description:
      'Address belongs to another account, or the account already has a different verified email',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  async verifyEmail(
    @GetUser() user: UserResponseDto,
    @Body() dto: VerifyContactDto,
  ): Promise<{ message: string; data: UserResponseDto }> {
    const data = await this.contacts.verifyEmail(user.id, dto.accessToken);
    return { message: 'Email verified', data };
  }
}
