import { PipelineStage } from 'mongoose';
import { OrderStatus } from '../../common/enums/order-status.enum';
import { PaymentStatus } from '../../common/enums/payment-status.enum';
import { RefundStatus } from '../../common/enums/refund-status.enum';
import { PaymentRole } from '../../payments/domain/payment-role.enum';
import { RefundKind } from '../../refunds/domain/refund-kind.enum';
import { DEFAULT_CURRENCY } from '../accounting.types';
import { REPORT_TIMEZONE, ReportRange } from './report-range';

type Window = Pick<ReportRange, 'start' | 'end'>;

const within = ({ start, end }: Window) => ({ $gte: start, $lt: end });

/**
 * Captured money, dated by capture. Matches the overview's definition of
 * payments received: refunded payments count, duplicate captures do not.
 */
export function capturedPaymentFilter(window: Window) {
  return {
    status: { $in: [PaymentStatus.CAPTURED, PaymentStatus.REFUNDED] },
    role: { $ne: PaymentRole.DUPLICATE },
    currency: { $in: [DEFAULT_CURRENCY, null] },
    $or: [
      { capturedAt: within(window) },
      { capturedAt: null, createdAt: within(window) },
    ],
  };
}

export function duplicatePaymentFilter(window: Window) {
  return {
    ...capturedPaymentFilter(window),
    role: PaymentRole.DUPLICATE,
  };
}

export function paidOrderFilter(window: Window) {
  return {
    status: { $in: [OrderStatus.PAID, OrderStatus.REFUNDED] },
    paidAt: within(window),
  };
}

/** A completed refund is not written again, so updatedAt is when it completed. */
export function completedRefundFilter(window: Window, kind: RefundKind) {
  return {
    status: RefundStatus.COMPLETED,
    kind,
    updatedAt: within(window),
  };
}

export function sumAmountPipeline(match: object): PipelineStage[] {
  return [
    { $match: match as PipelineStage.Match['$match'] },
    {
      $group: {
        _id: null,
        amountPaise: { $sum: '$amount' },
        count: { $sum: 1 },
      },
    },
  ];
}

export function monthlyAmountPipeline(
  match: object,
  dateExpression: unknown,
): PipelineStage[] {
  return [
    { $match: match as PipelineStage.Match['$match'] },
    {
      $group: {
        _id: {
          $dateToString: {
            format: '%Y-%m',
            date: dateExpression as string,
            timezone: REPORT_TIMEZONE,
          },
        },
        amountPaise: { $sum: '$amount' },
      },
    },
  ];
}

const taxSums = {
  grossPaise: { $sum: '$tax.grossAmount' },
  taxablePaise: { $sum: '$tax.taxableAmount' },
  cgstPaise: { $sum: '$tax.cgst' },
  sgstPaise: { $sum: '$tax.sgst' },
  igstPaise: { $sum: '$tax.igst' },
  taxPaise: { $sum: '$tax.taxAmount' },
  invoices: { $sum: 1 },
};

const issuedMatch = (window: Window): PipelineStage.Match => ({
  $match: { issuedAt: within(window) },
});

export function invoiceTotalsPipeline(window: Window): PipelineStage[] {
  return [issuedMatch(window), { $group: { _id: null, ...taxSums } }];
}

export function invoiceReportPipeline(window: Window): PipelineStage[] {
  return [
    issuedMatch(window),
    {
      $facet: {
        totals: [{ $group: { _id: null, ...taxSums } }],
        byPlace: [
          {
            $group: {
              _id: {
                stateCode: {
                  $ifNull: ['$tax.buyerStateCode', '$billing.stateCode'],
                },
                taxRate: '$tax.taxRate',
                supplyType: '$tax.supplyType',
              },
              state: { $first: '$billing.state' },
              ...taxSums,
            },
          },
        ],
        bySac: [
          {
            $group: {
              _id: { sacCode: '$sacCode', taxRate: '$tax.taxRate' },
              sacDescription: { $first: '$sacDescription' },
              ...taxSums,
            },
          },
        ],
        series: [
          { $sort: { sequence: 1 } },
          {
            $group: {
              _id: {
                prefix: '$invoiceSeriesPrefix',
                financialYear: '$financialYear',
              },
              firstNumber: { $first: '$invoiceNumber' },
              lastNumber: { $last: '$invoiceNumber' },
              firstSequence: { $first: '$sequence' },
              lastSequence: { $last: '$sequence' },
              count: { $sum: 1 },
            },
          },
        ],
      },
    },
  ];
}

export function orderTotalsPipeline(window: Window): PipelineStage[] {
  return [
    { $match: paidOrderFilter(window) },
    {
      $group: {
        _id: '$userId',
        amountPaise: { $sum: '$amount' },
        orders: { $sum: 1 },
      },
    },
    {
      $group: {
        _id: null,
        buyers: { $sum: 1 },
        orders: { $sum: '$orders' },
        amountPaise: { $sum: '$amountPaise' },
      },
    },
  ];
}

const invoiceLookup: PipelineStage.Lookup = {
  $lookup: {
    from: 'tax_invoices',
    localField: '_id',
    foreignField: 'orderId',
    as: 'invoice',
  },
};

export function orderBreakdownPipeline(window: Window): PipelineStage[] {
  return [
    { $match: paidOrderFilter(window) },
    {
      $facet: {
        products: [
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.productId',
              productName: { $first: '$items.productName' },
              productCode: { $first: '$items.productCode' },
              orders: { $sum: 1 },
              amountPaise: { $sum: '$items.amount' },
            },
          },
        ],
        durations: [
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.durationPreset',
              orders: { $sum: 1 },
              amountPaise: { $sum: '$items.amount' },
            },
          },
        ],
        uninvoiced: [
          invoiceLookup,
          { $match: { invoice: { $size: 0 } } },
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              amountPaise: { $sum: '$amount' },
            },
          },
        ],
      },
    },
  ];
}

/** Completed order refunds with the order and invoice each one reverses. */
export function refundDetailPipeline(window: Window): PipelineStage[] {
  return [
    { $match: completedRefundFilter(window, RefundKind.ORDER) },
    { $sort: { updatedAt: -1, _id: -1 } },
    {
      $lookup: {
        from: 'orders',
        localField: 'orderId',
        foreignField: '_id',
        as: 'order',
      },
    },
    {
      $lookup: {
        from: 'tax_invoices',
        localField: 'orderId',
        foreignField: 'orderId',
        as: 'invoice',
      },
    },
    {
      $project: {
        orderId: 1,
        amount: 1,
        partial: 1,
        updatedAt: 1,
        order: { $arrayElemAt: ['$order', 0] },
        invoice: { $arrayElemAt: ['$invoice', 0] },
      },
    },
  ];
}

export function salesPagePipeline(
  window: Window,
  page: number,
  limit: number,
): PipelineStage[] {
  return [
    { $match: paidOrderFilter(window) },
    {
      $facet: {
        rows: [
          { $sort: { paidAt: -1, _id: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          invoiceLookup,
          { $addFields: { invoice: { $arrayElemAt: ['$invoice', 0] } } },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ];
}
