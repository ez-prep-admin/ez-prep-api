import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class PaymentRangeQueryDto {
  @ApiProperty({ example: '2026-11-01', description: 'First day, IST' })
  @Matches(DAY, { message: 'from must be a date as YYYY-MM-DD' })
  from: string;

  @ApiProperty({ example: '2026-11-30', description: 'Last day, IST' })
  @Matches(DAY, { message: 'to must be a date as YYYY-MM-DD' })
  to: string;
}

export class PaymentSummaryQueryDto extends PaymentRangeQueryDto {
  /** A string, because implicit conversion reads the text "false" as true. */
  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  refresh?: string;
}

export class PaymentTransactionsQueryDto extends PaymentRangeQueryDto {
  @ApiPropertyOptional({ enum: ['sales', 'refunds'], default: 'sales' })
  @IsOptional()
  @IsIn(['sales', 'refunds'])
  type?: 'sales' | 'refunds';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @ApiPropertyOptional({ default: 20, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}
