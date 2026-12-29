import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The title is the only editable field of a published test. */
export class RenameMockTestDto {
  @ApiProperty({ maxLength: 200, example: 'Optics Practice Set 2' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  title: string;
}
