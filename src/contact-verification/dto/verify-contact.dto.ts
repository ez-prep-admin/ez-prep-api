import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** No email or phone field by design: MSG91 reports what was verified. */
export class VerifyContactDto {
  @ApiProperty({
    description:
      'Access token returned by the MSG91 widget after the OTP was entered. The email or phone number is taken from MSG91, never from the client.',
  })
  @IsString({ message: 'Access token must be a valid string' })
  @IsNotEmpty({ message: 'Access token is required' })
  @MaxLength(4096)
  accessToken: string;
}
