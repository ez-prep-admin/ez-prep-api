import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Min } from 'class-validator';

export class CompleteSessionDto {
  @ApiPropertyOptional({
    description:
      'Index of the section the client is finishing (`currentSessionIndex` it last saw). If the attempt has already moved past it, the server does not advance and returns the current section, so a retried request can never skip a section. Omit for the legacy behaviour.',
    example: 0,
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  sessionIndex?: number;
}
