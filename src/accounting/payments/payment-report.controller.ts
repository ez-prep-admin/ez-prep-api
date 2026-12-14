import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { UserRole } from '../../common/enums/user-role.enum';
import {
  PaymentSummaryQueryDto,
  PaymentTransactionsQueryDto,
} from './dto/payment-report-query.dto';
import { PaymentReportService } from './payment-report.service';

@ApiTags('admin-accounting')
@Controller('admin/accounting/payments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@ApiBearerAuth('JWT-auth')
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT token' })
@ApiForbiddenResponse({ description: 'Admin role required' })
export class PaymentReportController {
  constructor(private readonly reports: PaymentReportService) {}

  @Get('summary')
  @ApiOperation({
    summary: 'Payments and GST for a date range (Admin)',
    description:
      'Days are IST and inclusive. Cached per range for an hour; refresh=true recalculates.',
  })
  async summary(@Query() query: PaymentSummaryQueryDto) {
    const data = await this.reports.getSummary(
      query.from,
      query.to,
      query.refresh === 'true',
    );
    return { message: 'Payments report retrieved successfully', data };
  }

  @Get('transactions')
  @ApiOperation({
    summary: 'Sales or refunds in a date range (Admin)',
    description: 'Live, paginated rows for the table and CSV export.',
  })
  async transactions(@Query() query: PaymentTransactionsQueryDto) {
    const result = await this.reports.getTransactions(query);
    return {
      message: 'Transactions retrieved successfully',
      data: result.rows,
      pagination: result.pagination,
    };
  }
}
