/** All money is integer paise in INR. */

export interface TaxAmounts {
  grossPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
}

export interface PeriodTotals {
  collectedPaise: number;
  paymentCount: number;
  refundedPaise: number;
  refundCount: number;
  netPaise: number;
  paidOrders: number;
  buyers: number;
  averageOrderPaise: number;
  /** GST on invoices issued, less the GST share of refunds. */
  gstPaise: number;
}

export interface PaymentChecks {
  invoicedPaise: number;
  uninvoicedOrders: number;
  uninvoicedPaise: number;
  /** Money collected minus money invoiced. Zero when the two agree. */
  collectedVsInvoicedPaise: number;
  duplicateCaptures: number;
  duplicateCapturePaise: number;
  duplicateRefundedPaise: number;
}

export interface GstPlaceRow extends TaxAmounts {
  stateCode: string;
  state: string;
  taxRate: number;
  supplyType: string;
  invoices: number;
}

export interface GstSacRow extends TaxAmounts {
  sacCode: string;
  sacDescription: string;
  taxRate: number;
  invoices: number;
}

export interface InvoiceSeriesRow {
  prefix: string;
  financialYear: string;
  firstNumber: string;
  lastNumber: string;
  count: number;
  /** Numbers between first and last that are not dated in this period. */
  gaps: number;
}

export interface GstSummary {
  sales: TaxAmounts & { invoices: number };
  refunds: TaxAmounts & { count: number };
  net: TaxAmounts;
  /** Net of refunds. */
  byPlace: GstPlaceRow[];
  /** Net of refunds. */
  bySac: GstSacRow[];
  series: InvoiceSeriesRow[];
}

export interface ProductMoneyRow {
  productId: string;
  productName: string;
  productCode?: string;
  orders: number;
  amountPaise: number;
  refundedPaise: number;
}

export interface DurationMoneyRow {
  durationPreset: string;
  orders: number;
  amountPaise: number;
}

export interface TrendRow {
  /** YYYY-MM in India. */
  month: string;
  collectedPaise: number;
  refundedPaise: number;
}

export interface PaymentReportBody {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  totals: PeriodTotals;
  previous: PeriodTotals;
  checks: PaymentChecks;
  gst: GstSummary;
  products: ProductMoneyRow[];
  durations: DurationMoneyRow[];
  trend: TrendRow[];
}

export interface PaymentReport extends PaymentReportBody {
  computedAt: string;
  freshUntil: string;
}

export type TransactionType = 'sales' | 'refunds';

export interface TransactionRow extends TaxAmounts {
  id: string;
  orderId: string;
  date: string;
  orderNumber: string;
  invoiceNumber: string | null;
  productName: string;
  durationPreset: string;
  buyerName: string;
  state: string;
  stateCode: string;
  supplyType: string;
  taxRate: number;
  /** Order status for a sale; FULL or PARTIAL for a refund. */
  status: string;
}

export interface TransactionPage {
  rows: TransactionRow[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}
