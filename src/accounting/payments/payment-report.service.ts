import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';
import { TaxInvoice } from '../../invoices/schemas/tax-invoice.schema';
import { Order } from '../../orders/schemas/order.schema';
import { Payment } from '../../payments/schemas/payment.schema';
import { RefundKind } from '../../refunds/domain/refund-kind.enum';
import { Refund } from '../../refunds/schemas/refund.schema';
import { PaymentReportCache } from './payment-report.cache';
import {
  capturedPaymentFilter,
  completedRefundFilter,
  duplicatePaymentFilter,
  invoiceReportPipeline,
  invoiceTotalsPipeline,
  monthlyAmountPipeline,
  orderBreakdownPipeline,
  orderTotalsPipeline,
  refundDetailPipeline,
  salesPagePipeline,
  sumAmountPipeline,
} from './payment-report.filters';
import {
  GstSummary,
  PaymentReport,
  PaymentReportBody,
  PeriodTotals,
  ProductMoneyRow,
  TaxAmounts,
  TransactionPage,
  TransactionRow,
  TransactionType,
} from './payment-report.types';
import {
  parseReportRange,
  previousRange,
  ReportRange,
  trendWindow,
} from './report-range';

type ObjectIdLike = { toString(): string };

interface TaxSnapshot {
  grossAmount: number;
  taxableAmount: number;
  taxAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  taxRate: number;
  supplyType?: string;
  buyerStateCode?: string;
}

interface OrderDoc {
  _id: ObjectIdLike;
  orderNumber: string;
  status: string;
  amount: number;
  paidAt: Date;
  tax: TaxSnapshot;
  billing: { name: string; state: string; stateCode: string };
  items: Array<{
    productId: ObjectIdLike;
    productName: string;
    productCode?: string;
    durationPreset: string;
    amount: number;
  }>;
}

interface InvoiceDoc {
  invoiceNumber: string;
  sacCode: string;
  sacDescription: string;
  tax: TaxSnapshot;
  billing: OrderDoc['billing'];
}

interface RefundDoc {
  _id: ObjectIdLike;
  orderId: ObjectIdLike;
  amount: number;
  partial?: boolean;
  updatedAt: Date;
  order?: OrderDoc;
  invoice?: InvoiceDoc;
}

type TaxGroup = TaxAmounts & { invoices: number };

interface InvoiceFacets {
  totals: TaxGroup[];
  byPlace: Array<
    TaxGroup & {
      _id: { stateCode: string; taxRate: number; supplyType?: string };
      state: string;
    }
  >;
  bySac: Array<
    TaxGroup & {
      _id: { sacCode: string; taxRate: number };
      sacDescription: string;
    }
  >;
  series: Array<{
    _id: { prefix: string; financialYear: string };
    firstNumber: string;
    lastNumber: string;
    firstSequence: number;
    lastSequence: number;
    count: number;
  }>;
}

interface AmountGroup {
  _id?: unknown;
  amountPaise: number;
  count: number;
}

interface OrderTotals {
  buyers: number;
  orders: number;
  amountPaise: number;
}

interface OrderFacets {
  products: Array<{
    _id: ObjectIdLike;
    productName: string;
    productCode?: string;
    orders: number;
    amountPaise: number;
  }>;
  durations: Array<{ _id: string; orders: number; amountPaise: number }>;
  uninvoiced: AmountGroup[];
}

type Aggregatable = {
  aggregate(pipeline: PipelineStage[]): {
    allowDiskUse(allow: boolean): { exec(): Promise<unknown> };
  };
};

@Injectable()
export class PaymentReportService {
  constructor(
    @InjectModel(Order.name) private readonly orders: Model<Order>,
    @InjectModel(Payment.name) private readonly payments: Model<Payment>,
    @InjectModel(Refund.name) private readonly refunds: Model<Refund>,
    @InjectModel(TaxInvoice.name)
    private readonly invoices: Model<TaxInvoice>,
    private readonly cache: PaymentReportCache,
  ) {}

  getSummary(
    from: string,
    to: string,
    forceRefresh = false,
  ): Promise<PaymentReport> {
    const range = parseReportRange(from, to);
    return this.cache.get(range, () => this.compute(range), forceRefresh);
  }

  async compute(
    range: ReportRange,
    now = new Date(),
  ): Promise<PaymentReportBody> {
    const before = previousRange(range);
    const trend = trendWindow(now);
    const [
      collected,
      refunds,
      orderTotals,
      invoiceFacets,
      orderFacets,
      duplicates,
      duplicateRefunds,
      previous,
      trendCollected,
      trendRefunded,
    ] = await Promise.all([
      this.sum(this.payments, capturedPaymentFilter(range)),
      this.run<RefundDoc>(this.refunds, refundDetailPipeline(range)),
      this.run<OrderTotals>(this.orders, orderTotalsPipeline(range)),
      this.run<InvoiceFacets>(this.invoices, invoiceReportPipeline(range)),
      this.run<OrderFacets>(this.orders, orderBreakdownPipeline(range)),
      this.sum(this.payments, duplicatePaymentFilter(range)),
      this.sum(
        this.refunds,
        completedRefundFilter(range, RefundKind.DUPLICATE_CAPTURE),
      ),
      this.periodTotals(before),
      this.run<{ _id: string; amountPaise: number }>(
        this.payments,
        monthlyAmountPipeline(capturedPaymentFilter(trend), {
          $ifNull: ['$capturedAt', '$createdAt'],
        }),
      ),
      this.run<{ _id: string; amountPaise: number }>(
        this.refunds,
        monthlyAmountPipeline(
          completedRefundFilter(trend, RefundKind.ORDER),
          '$updatedAt',
        ),
      ),
    ]);

    const invoiced = invoiceFacets[0];
    const breakdown = orderFacets[0];
    const gst = gstSummary(invoiced, refunds);
    const totals = periodTotals(
      collected,
      refunds,
      orderTotals[0],
      gst.net.taxPaise,
    );
    const uninvoiced = breakdown?.uninvoiced[0];

    return {
      range: { from: range.from, to: range.to },
      previousRange: { from: before.from, to: before.to },
      totals,
      previous,
      checks: {
        invoicedPaise: gst.sales.grossPaise,
        uninvoicedOrders: uninvoiced?.count ?? 0,
        uninvoicedPaise: uninvoiced?.amountPaise ?? 0,
        collectedVsInvoicedPaise: totals.collectedPaise - gst.sales.grossPaise,
        duplicateCaptures: duplicates.count,
        duplicateCapturePaise: duplicates.amountPaise,
        duplicateRefundedPaise: duplicateRefunds.amountPaise,
      },
      gst,
      products: productRows(breakdown, refunds),
      durations: (breakdown?.durations ?? [])
        .map(row => ({
          durationPreset: row._id,
          orders: row.orders,
          amountPaise: row.amountPaise,
        }))
        .sort((left, right) => right.amountPaise - left.amountPaise),
      trend: trend.months.map(month => ({
        month,
        collectedPaise:
          trendCollected.find(row => row._id === month)?.amountPaise ?? 0,
        refundedPaise:
          trendRefunded.find(row => row._id === month)?.amountPaise ?? 0,
      })),
    };
  }

  async getTransactions(options: {
    from: string;
    to: string;
    type?: TransactionType;
    page?: number;
    limit?: number;
  }): Promise<TransactionPage> {
    const range = parseReportRange(options.from, options.to);
    const page = options.page ?? 1;
    const limit = options.limit ?? 20;
    const { rows, total } =
      options.type === 'refunds'
        ? await this.refundPage(range, page, limit)
        : await this.salesPage(range, page, limit);
    return {
      rows,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private async salesPage(range: ReportRange, page: number, limit: number) {
    const [facets] = await this.run<{
      rows: Array<OrderDoc & { invoice?: InvoiceDoc }>;
      total: Array<{ count: number }>;
    }>(this.orders, salesPagePipeline(range, page, limit));
    return {
      rows: (facets?.rows ?? []).map(saleRow),
      total: facets?.total[0]?.count ?? 0,
    };
  }

  private async refundPage(range: ReportRange, page: number, limit: number) {
    const [rows, total] = await Promise.all([
      this.run<RefundDoc>(this.refunds, [
        ...refundDetailPipeline(range),
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ]),
      this.sum(this.refunds, completedRefundFilter(range, RefundKind.ORDER)),
    ]);
    return { rows: rows.map(refundRow), total: total.count };
  }

  private async periodTotals(range: ReportRange): Promise<PeriodTotals> {
    const [collected, refunds, orderTotals, invoiceTotals] = await Promise.all([
      this.sum(this.payments, capturedPaymentFilter(range)),
      this.run<RefundDoc>(this.refunds, refundDetailPipeline(range)),
      this.run<OrderTotals>(this.orders, orderTotalsPipeline(range)),
      this.run<TaxGroup>(this.invoices, invoiceTotalsPipeline(range)),
    ]);
    const refundedTax = refunds.reduce(
      (total, refund) => total + refundTax(refund).taxPaise,
      0,
    );
    return periodTotals(
      collected,
      refunds,
      orderTotals[0],
      (invoiceTotals[0]?.taxPaise ?? 0) - refundedTax,
    );
  }

  private async sum(
    model: Aggregatable,
    match: object,
  ): Promise<{ amountPaise: number; count: number }> {
    const [row] = await this.run<AmountGroup>(model, sumAmountPipeline(match));
    return { amountPaise: row?.amountPaise ?? 0, count: row?.count ?? 0 };
  }

  private run<T>(model: Aggregatable, pipeline: PipelineStage[]): Promise<T[]> {
    return model.aggregate(pipeline).allowDiskUse(true).exec() as Promise<T[]>;
  }
}

const TAX_KEYS = [
  'grossPaise',
  'taxablePaise',
  'cgstPaise',
  'sgstPaise',
  'igstPaise',
  'taxPaise',
] as const;

function zeroTax(): TaxAmounts {
  return {
    grossPaise: 0,
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    taxPaise: 0,
  };
}

function addTax(target: TaxAmounts, value: TaxAmounts, sign = 1): void {
  for (const key of TAX_KEYS) {
    target[key] += sign * value[key];
  }
}

function snapshotTax(tax: TaxSnapshot | undefined): TaxAmounts {
  if (!tax) {
    return zeroTax();
  }
  return {
    grossPaise: tax.grossAmount,
    taxablePaise: tax.taxableAmount,
    cgstPaise: tax.cgst,
    sgstPaise: tax.sgst,
    igstPaise: tax.igst,
    taxPaise: tax.taxAmount,
  };
}

/** The share of a sale's tax that a refund of `amount` reverses. */
export function prorateTax(
  tax: TaxSnapshot | undefined,
  amount: number,
): TaxAmounts {
  if (!tax || tax.grossAmount <= 0) {
    return { ...zeroTax(), grossPaise: amount, taxablePaise: amount };
  }
  const share = Math.min(1, amount / tax.grossAmount);
  const cgstPaise = Math.round(tax.cgst * share);
  const sgstPaise = Math.round(tax.sgst * share);
  const igstPaise = Math.round(tax.igst * share);
  const taxPaise = cgstPaise + sgstPaise + igstPaise;
  return {
    grossPaise: amount,
    taxablePaise: amount - taxPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    taxPaise,
  };
}

/** A refund of an order that was never invoiced has no invoiced tax to reverse. */
function refundTax(refund: RefundDoc): TaxAmounts {
  return refund.invoice
    ? prorateTax(refund.invoice.tax, refund.amount)
    : zeroTax();
}

function periodTotals(
  collected: { amountPaise: number; count: number },
  refunds: RefundDoc[],
  orders: OrderTotals | undefined,
  gstPaise: number,
): PeriodTotals {
  const refundedPaise = refunds.reduce(
    (total, refund) => total + refund.amount,
    0,
  );
  const paidOrders = orders?.orders ?? 0;
  return {
    collectedPaise: collected.amountPaise,
    paymentCount: collected.count,
    refundedPaise,
    refundCount: refunds.length,
    netPaise: collected.amountPaise - refundedPaise,
    paidOrders,
    buyers: orders?.buyers ?? 0,
    averageOrderPaise:
      paidOrders > 0 ? Math.round((orders?.amountPaise ?? 0) / paidOrders) : 0,
    gstPaise,
  };
}

function taxOfGroup(group: TaxGroup | undefined): TaxAmounts {
  const amounts = zeroTax();
  if (group) {
    addTax(amounts, group);
  }
  return amounts;
}

/** Sales as invoiced, the refunds in the same period, and the difference. */
export function gstSummary(
  invoiced: InvoiceFacets | undefined,
  refunds: RefundDoc[],
): GstSummary {
  const sales = taxOfGroup(invoiced?.totals[0]);
  const refunded = zeroTax();
  let refundedInvoices = 0;

  const places = new Map<string, GstSummary['byPlace'][number]>();
  const sacs = new Map<string, GstSummary['bySac'][number]>();

  const place = (
    stateCode: string,
    state: string,
    taxRate: number,
    supplyType: string,
  ) => {
    const key = `${stateCode}|${taxRate}|${supplyType}`;
    let row = places.get(key);
    if (!row) {
      row = {
        stateCode,
        state,
        taxRate,
        supplyType,
        invoices: 0,
        ...zeroTax(),
      };
      places.set(key, row);
    }
    return row;
  };
  const sac = (sacCode: string, sacDescription: string, taxRate: number) => {
    const key = `${sacCode}|${taxRate}`;
    let row = sacs.get(key);
    if (!row) {
      row = { sacCode, sacDescription, taxRate, invoices: 0, ...zeroTax() };
      sacs.set(key, row);
    }
    return row;
  };

  for (const group of invoiced?.byPlace ?? []) {
    const row = place(
      group._id.stateCode,
      group.state,
      group._id.taxRate,
      group._id.supplyType ?? '',
    );
    row.invoices += group.invoices;
    addTax(row, group);
  }
  for (const group of invoiced?.bySac ?? []) {
    const row = sac(group._id.sacCode, group.sacDescription, group._id.taxRate);
    row.invoices += group.invoices;
    addTax(row, group);
  }

  for (const refund of refunds) {
    const invoice = refund.invoice;
    if (!invoice) {
      continue;
    }
    const amounts = refundTax(refund);
    refundedInvoices += 1;
    addTax(refunded, amounts);
    addTax(
      place(
        invoice.tax.buyerStateCode ?? invoice.billing.stateCode,
        invoice.billing.state,
        invoice.tax.taxRate,
        invoice.tax.supplyType ?? '',
      ),
      amounts,
      -1,
    );
    addTax(
      sac(invoice.sacCode, invoice.sacDescription, invoice.tax.taxRate),
      amounts,
      -1,
    );
  }

  const net = { ...sales };
  addTax(net, refunded, -1);

  return {
    sales: { ...sales, invoices: invoiced?.totals[0]?.invoices ?? 0 },
    refunds: { ...refunded, count: refundedInvoices },
    net,
    byPlace: [...places.values()].sort(
      (left, right) =>
        left.stateCode.localeCompare(right.stateCode) ||
        left.taxRate - right.taxRate,
    ),
    bySac: [...sacs.values()].sort(
      (left, right) =>
        left.sacCode.localeCompare(right.sacCode) ||
        left.taxRate - right.taxRate,
    ),
    series: (invoiced?.series ?? [])
      .map(row => ({
        prefix: row._id.prefix,
        financialYear: row._id.financialYear,
        firstNumber: row.firstNumber,
        lastNumber: row.lastNumber,
        count: row.count,
        gaps: Math.max(0, row.lastSequence - row.firstSequence + 1 - row.count),
      }))
      .sort(
        (left, right) =>
          left.financialYear.localeCompare(right.financialYear) ||
          left.prefix.localeCompare(right.prefix),
      ),
  };
}

/**
 * Money per product for sales in the period, with the period's refunds. A
 * product refunded here but sold earlier appears with zero sales.
 */
function productRows(
  breakdown: OrderFacets | undefined,
  refunds: RefundDoc[],
): ProductMoneyRow[] {
  const rows = new Map<string, ProductMoneyRow>();
  for (const group of breakdown?.products ?? []) {
    const productId = String(group._id);
    rows.set(productId, {
      productId,
      productName: group.productName,
      ...(group.productCode ? { productCode: group.productCode } : {}),
      orders: group.orders,
      amountPaise: group.amountPaise,
      refundedPaise: 0,
    });
  }
  for (const refund of refunds) {
    const order = refund.order;
    if (!order || order.amount <= 0) {
      continue;
    }
    let remaining = refund.amount;
    order.items.forEach((item, index) => {
      const share =
        index === order.items.length - 1
          ? remaining
          : Math.round((refund.amount * item.amount) / order.amount);
      remaining -= share;
      const productId = String(item.productId);
      const row = rows.get(productId) ?? {
        productId,
        productName: item.productName,
        ...(item.productCode ? { productCode: item.productCode } : {}),
        orders: 0,
        amountPaise: 0,
        refundedPaise: 0,
      };
      row.refundedPaise += share;
      rows.set(productId, row);
    });
  }
  return [...rows.values()].sort(
    (left, right) =>
      right.amountPaise - left.amountPaise ||
      left.productName.localeCompare(right.productName),
  );
}

function describeItems(order: OrderDoc | undefined) {
  return {
    productName: (order?.items ?? []).map(item => item.productName).join(', '),
    durationPreset: (order?.items ?? [])
      .map(item => item.durationPreset)
      .join(', '),
  };
}

function describeBuyer(
  billing: OrderDoc['billing'] | undefined,
  tax: TaxSnapshot | undefined,
) {
  return {
    buyerName: billing?.name ?? '',
    state: billing?.state ?? '',
    stateCode: tax?.buyerStateCode ?? billing?.stateCode ?? '',
    supplyType: tax?.supplyType ?? '',
    taxRate: tax?.taxRate ?? 0,
  };
}

function saleRow(order: OrderDoc & { invoice?: InvoiceDoc }): TransactionRow {
  const tax = order.invoice?.tax ?? order.tax;
  return {
    id: String(order._id),
    orderId: String(order._id),
    date: order.paidAt.toISOString(),
    orderNumber: order.orderNumber,
    invoiceNumber: order.invoice?.invoiceNumber ?? null,
    ...describeItems(order),
    ...describeBuyer(order.invoice?.billing ?? order.billing, tax),
    ...snapshotTax(tax),
    status: order.status,
  };
}

function refundRow(refund: RefundDoc): TransactionRow {
  const { order, invoice } = refund;
  const tax = invoice?.tax ?? order?.tax;
  return {
    id: String(refund._id),
    orderId: String(refund.orderId),
    date: refund.updatedAt.toISOString(),
    orderNumber: order?.orderNumber ?? '',
    invoiceNumber: invoice?.invoiceNumber ?? null,
    ...describeItems(order),
    ...describeBuyer(invoice?.billing ?? order?.billing, tax),
    ...(invoice
      ? prorateTax(invoice.tax, refund.amount)
      : { ...zeroTax(), grossPaise: refund.amount }),
    status: refund.partial ? 'PARTIAL' : 'FULL',
  };
}
