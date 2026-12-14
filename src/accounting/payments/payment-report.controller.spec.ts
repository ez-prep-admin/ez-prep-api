import { ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { UserRole } from '../../common/enums/user-role.enum';
import {
  PaymentSummaryQueryDto,
  PaymentTransactionsQueryDto,
} from './dto/payment-report-query.dto';
import { PaymentReportController } from './payment-report.controller';
import { PaymentReportService } from './payment-report.service';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});

const validate = (metatype: new () => object, value: object) =>
  pipe.transform(value, { type: 'query', metatype });

const range = { from: '2026-11-01', to: '2026-11-30' };

describe('PaymentReportController', () => {
  const reports = {
    getSummary: jest.fn().mockResolvedValue({ totals: {} }),
    getTransactions: jest.fn().mockResolvedValue({
      rows: [],
      pagination: { total: 0, page: 1, limit: 20, totalPages: 0 },
    }),
  };
  const controller = new PaymentReportController(
    reports as unknown as PaymentReportService,
  );

  it('is limited to signed-in admins', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, PaymentReportController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, PaymentReportController)).toEqual([
      UserRole.ADMIN,
    ]);
  });

  it('forces a refresh only for the text "true"', async () => {
    await controller.summary({ ...range, refresh: 'false' });
    expect(reports.getSummary).toHaveBeenLastCalledWith(
      range.from,
      range.to,
      false,
    );

    await controller.summary({ ...range, refresh: 'true' });
    expect(reports.getSummary).toHaveBeenLastCalledWith(
      range.from,
      range.to,
      true,
    );
  });

  it('returns transaction rows with their pagination', async () => {
    await expect(controller.transactions(range)).resolves.toMatchObject({
      data: [],
      pagination: { total: 0 },
    });
  });

  it('accepts and converts a valid query', async () => {
    await expect(
      validate(PaymentTransactionsQueryDto, {
        ...range,
        type: 'refunds',
        page: '2',
        limit: '500',
      }),
    ).resolves.toMatchObject({ page: 2, limit: 500, type: 'refunds' });
  });

  it.each([
    [PaymentSummaryQueryDto, { from: range.from }],
    [PaymentSummaryQueryDto, { ...range, from: '2026-11-01T00:00:00Z' }],
    [PaymentSummaryQueryDto, { ...range, refresh: '1' }],
    [PaymentSummaryQueryDto, { ...range, other: 'x' }],
    [PaymentTransactionsQueryDto, { ...range, type: 'all' }],
    [PaymentTransactionsQueryDto, { ...range, limit: '501' }],
    [PaymentTransactionsQueryDto, { ...range, page: '0' }],
  ])('rejects %p %p', async (metatype, value) => {
    await expect(validate(metatype, value)).rejects.toMatchObject({
      status: 400,
    });
  });
});
