import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import {
  TaxInvoice,
  TaxInvoiceSchema,
} from '../../invoices/schemas/tax-invoice.schema';
import { Order, OrderSchema } from '../../orders/schemas/order.schema';
import { Payment, PaymentSchema } from '../../payments/schemas/payment.schema';
import { Refund, RefundSchema } from '../../refunds/schemas/refund.schema';
import { paymentsReceivedPipeline } from '../accounting.filters';
import { PaymentReportCache } from './payment-report.cache';
import { PaymentReportService, prorateTax } from './payment-report.service';
import { parseReportRange } from './report-range';

const PACK_A = new Types.ObjectId();
const PACK_B = new Types.ObjectId();
const BUYER_1 = new Types.ObjectId();
const BUYER_2 = new Types.ObjectId();

const ist = (value: string) => new Date(`${value}+05:30`);

/** 1180.00 inclusive of 18% GST. */
const intra = {
  grossAmount: 118000,
  taxableAmount: 100000,
  taxAmount: 18000,
  cgst: 9000,
  sgst: 9000,
  igst: 0,
  taxRate: 18,
  supplyType: 'INTRA_STATE',
  buyerStateCode: '32',
};
/** 590.00 inclusive of 18% GST. */
const inter = {
  grossAmount: 59000,
  taxableAmount: 50000,
  taxAmount: 9000,
  cgst: 0,
  sgst: 0,
  igst: 9000,
  taxRate: 18,
  supplyType: 'INTER_STATE',
  buyerStateCode: '29',
};

describe('PaymentReportService against MongoDB', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let orders: Model<Order>;
  let payments: Model<Payment>;
  let refunds: Model<Refund>;
  let invoices: Model<TaxInvoice>;
  let service: PaymentReportService;
  let sequence = 0;

  const november = parseReportRange('2026-11-01', '2026-11-30');
  const today = ist('2026-12-14T12:00:00');

  async function sale(options: {
    at: string;
    tax: typeof intra;
    product?: Types.ObjectId;
    buyer?: Types.ObjectId;
    state?: string;
    status?: string;
    invoiced?: boolean;
  }) {
    sequence += 1;
    const orderId = new Types.ObjectId();
    const paidAt = ist(options.at);
    const product = options.product ?? PACK_A;
    const billing = {
      name: `Buyer ${sequence}`,
      state: options.state ?? (options.tax === inter ? 'Karnataka' : 'Kerala'),
      stateCode: options.tax.buyerStateCode,
    };
    const userId = options.buyer ?? BUYER_1;
    const amount = options.tax.grossAmount;

    await orders.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${sequence}`,
      userId,
      status: options.status ?? 'PAID',
      amount,
      currency: 'INR',
      paidAt,
      tax: options.tax,
      billing,
      items: [
        {
          productId: product,
          productName: product === PACK_A ? 'Pack A' : 'Pack B',
          durationPreset: product === PACK_A ? '12M' : '1M',
          amount,
        },
      ],
      idempotencyKey: `key-${sequence}`,
    });
    const payment = await payments.collection.insertOne({
      orderId,
      userId,
      amount,
      currency: 'INR',
      status: options.status === 'REFUNDED' ? 'REFUNDED' : 'CAPTURED',
      role: 'PRIMARY',
      capturedAt: paidAt,
      createdAt: paidAt,
    });
    if (options.invoiced !== false) {
      await invoices.collection.insertOne({
        orderId,
        invoiceNumber: `EZ/2026-27/${String(sequence).padStart(4, '0')}`,
        invoiceSeriesPrefix: 'EZ',
        financialYear: '2026-27',
        sequence,
        sacCode: '999293',
        sacDescription: 'Online coaching',
        tax: options.tax,
        billing,
        issuedAt: paidAt,
      });
    }
    return { orderId, paymentId: payment.insertedId };
  }

  async function refund(
    target: { orderId: Types.ObjectId; paymentId: unknown },
    amount: number,
    at: string,
    extra: Record<string, unknown> = {},
  ) {
    await refunds.collection.insertOne({
      orderId: target.orderId,
      paymentId: target.paymentId,
      amount,
      status: 'COMPLETED',
      kind: 'ORDER',
      updatedAt: ist(at),
      ...extra,
    });
  }

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose
      .createConnection(mongo.getUri(), { autoIndex: false })
      .asPromise();
    orders = connection.model<Order>(Order.name, OrderSchema);
    payments = connection.model<Payment>(Payment.name, PaymentSchema);
    refunds = connection.model<Refund>(Refund.name, RefundSchema);
    invoices = connection.model<TaxInvoice>(TaxInvoice.name, TaxInvoiceSchema);
    service = new PaymentReportService(
      orders,
      payments,
      refunds,
      invoices,
      {} as PaymentReportCache,
    );

    // October: the comparison period, including the last second before IST midnight.
    const october = await sale({ at: '2026-10-05T12:00:00', tax: intra });
    await sale({ at: '2026-10-31T23:59:59', tax: inter });

    // November: the first and last seconds of the month both belong to it.
    await sale({ at: '2026-11-01T00:00:00', tax: intra });
    await sale({
      at: '2026-11-10T10:00:00',
      tax: inter,
      product: PACK_B,
      buyer: BUYER_2,
    });
    const returned = await sale({
      at: '2026-11-15T10:00:00',
      tax: intra,
      status: 'REFUNDED',
    });
    await sale({
      at: '2026-11-30T23:59:59',
      tax: inter,
      product: PACK_B,
      invoiced: false,
    });

    // December: outside.
    await sale({ at: '2026-12-01T00:00:00', tax: intra });

    // A full refund of a November sale and a half refund of an October one.
    await refund(returned, 118000, '2026-11-20T10:00:00');
    await refund(october, 59000, '2026-11-21T10:00:00', { partial: true });
    // Never counted: a failed refund.
    await refund(
      { orderId: new Types.ObjectId(), paymentId: new Types.ObjectId() },
      999,
      '2026-11-22T10:00:00',
      { status: 'FAILED' },
    );

    // A duplicate capture and its refund: never revenue.
    await payments.collection.insertOne({
      orderId: new Types.ObjectId(),
      amount: 118000,
      currency: 'INR',
      status: 'REFUNDED',
      role: 'DUPLICATE',
      capturedAt: ist('2026-11-12T10:00:00'),
    });
    await refund(
      { orderId: new Types.ObjectId(), paymentId: new Types.ObjectId() },
      118000,
      '2026-11-13T10:00:00',
      { kind: 'DUPLICATE_CAPTURE' },
    );
  }, 60_000);

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  it('totals the month and compares it with the month before', async () => {
    const report = await service.compute(november, today);

    expect(report.range).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(report.previousRange).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect(report.totals).toEqual({
      collectedPaise: 354000,
      paymentCount: 4,
      refundedPaise: 177000,
      refundCount: 2,
      netPaise: 177000,
      paidOrders: 4,
      buyers: 2,
      averageOrderPaise: 88500,
      // 45000 invoiced, less 18000 and 9000 refunded.
      gstPaise: 18000,
    });
    expect(report.previous).toMatchObject({
      collectedPaise: 177000,
      paidOrders: 2,
      refundedPaise: 0,
      gstPaise: 27000,
    });
  });

  it('reports what would make a GST filing disagree with the bank', async () => {
    const { checks } = await service.compute(november, today);

    expect(checks).toEqual({
      invoicedPaise: 295000,
      uninvoicedOrders: 1,
      uninvoicedPaise: 59000,
      collectedVsInvoicedPaise: 59000,
      duplicateCaptures: 1,
      duplicateCapturePaise: 118000,
      duplicateRefundedPaise: 118000,
    });
  });

  it('splits GST by place of supply and SAC, net of refunds', async () => {
    const { gst } = await service.compute(november, today);

    expect(gst.sales).toEqual({
      grossPaise: 295000,
      taxablePaise: 250000,
      cgstPaise: 18000,
      sgstPaise: 18000,
      igstPaise: 9000,
      taxPaise: 45000,
      invoices: 3,
    });
    expect(gst.refunds).toMatchObject({
      grossPaise: 177000,
      taxPaise: 27000,
      count: 2,
    });
    expect(gst.net).toMatchObject({ grossPaise: 118000, taxPaise: 18000 });
    expect(gst.byPlace).toEqual([
      expect.objectContaining({
        stateCode: '29',
        state: 'Karnataka',
        supplyType: 'INTER_STATE',
        igstPaise: 9000,
      }),
      expect.objectContaining({
        stateCode: '32',
        state: 'Kerala',
        grossPaise: 59000,
        cgstPaise: 4500,
        sgstPaise: 4500,
      }),
    ]);
    expect(gst.bySac).toEqual([
      expect.objectContaining({
        sacCode: '999293',
        invoices: 3,
        taxPaise: 18000,
      }),
    ]);
    expect(gst.series).toEqual([
      {
        prefix: 'EZ',
        financialYear: '2026-27',
        firstNumber: 'EZ/2026-27/0003',
        lastNumber: 'EZ/2026-27/0005',
        count: 3,
        gaps: 0,
      },
    ]);
  });

  it('shows money by product and plan, and a twelve month trend', async () => {
    const report = await service.compute(november, today);

    expect(report.products).toEqual([
      expect.objectContaining({
        productName: 'Pack A',
        orders: 2,
        amountPaise: 236000,
        refundedPaise: 177000,
      }),
      expect.objectContaining({
        productName: 'Pack B',
        orders: 2,
        amountPaise: 118000,
        refundedPaise: 0,
      }),
    ]);
    expect(report.durations).toEqual([
      { durationPreset: '12M', orders: 2, amountPaise: 236000 },
      { durationPreset: '1M', orders: 2, amountPaise: 118000 },
    ]);
    expect(report.trend).toHaveLength(12);
    expect(report.trend.slice(-3)).toEqual([
      { month: '2026-10', collectedPaise: 177000, refundedPaise: 0 },
      { month: '2026-11', collectedPaise: 354000, refundedPaise: 177000 },
      { month: '2026-12', collectedPaise: 118000, refundedPaise: 0 },
    ]);
  });

  it('keeps the same trend whichever period is chosen', async () => {
    const chosen = await service.compute(november, today);
    const earlier = await service.compute(
      parseReportRange('2026-10-01', '2026-10-31'),
      today,
    );

    expect(earlier.trend).toEqual(chosen.trend);
  });

  it('collects the same all-time total as the accounting overview', async () => {
    const overview = await payments.aggregate(paymentsReceivedPipeline());
    const report = await service.compute(
      parseReportRange('2026-01-01', '2026-12-31'),
    );

    expect(report.totals.collectedPaise).toBe(overview[0].amountPaise);
  });

  it('pages sales newest first, keeping the order that has no invoice', async () => {
    const first = await service.getTransactions({
      from: '2026-11-01',
      to: '2026-11-30',
      limit: 3,
    });
    const second = await service.getTransactions({
      from: '2026-11-01',
      to: '2026-11-30',
      page: 2,
      limit: 3,
    });

    expect(first.pagination).toEqual({
      total: 4,
      page: 1,
      limit: 3,
      totalPages: 2,
    });
    expect(first.rows.map(row => row.orderNumber)).toEqual([
      'ORD-6',
      'ORD-5',
      'ORD-4',
    ]);
    expect(second.rows.map(row => row.orderNumber)).toEqual(['ORD-3']);
    expect(first.rows[0]).toMatchObject({
      invoiceNumber: null,
      productName: 'Pack B',
      stateCode: '29',
      grossPaise: 59000,
      igstPaise: 9000,
      status: 'PAID',
    });
    expect(first.rows[1]).toMatchObject({
      invoiceNumber: 'EZ/2026-27/0005',
      status: 'REFUNDED',
    });
  });

  it('lists refunds with the tax each one reverses', async () => {
    const result = await service.getTransactions({
      from: '2026-11-01',
      to: '2026-11-30',
      type: 'refunds',
    });

    expect(result.pagination.total).toBe(2);
    expect(result.rows).toEqual([
      expect.objectContaining({
        orderNumber: 'ORD-1',
        grossPaise: 59000,
        cgstPaise: 4500,
        sgstPaise: 4500,
        taxablePaise: 50000,
        status: 'PARTIAL',
      }),
      expect.objectContaining({
        orderNumber: 'ORD-5',
        grossPaise: 118000,
        taxPaise: 18000,
        status: 'FULL',
      }),
    ]);
  });

  it('returns zeros for a period with no money', async () => {
    const report = await service.compute(
      parseReportRange('2024-01-01', '2024-01-31'),
    );

    expect(report.totals.collectedPaise).toBe(0);
    expect(report.totals.averageOrderPaise).toBe(0);
    expect(report.gst.net.taxPaise).toBe(0);
    expect(report.products).toEqual([]);
    expect(report.gst.series).toEqual([]);
  });
});

describe('prorateTax', () => {
  it('reverses the whole tax for a full refund', () => {
    expect(prorateTax(intra, 118000)).toMatchObject({
      taxablePaise: 100000,
      taxPaise: 18000,
    });
  });

  it('keeps taxable plus tax equal to the amount refunded', () => {
    const share = prorateTax(intra, 3333);

    expect(share.taxablePaise + share.taxPaise).toBe(3333);
  });
});
