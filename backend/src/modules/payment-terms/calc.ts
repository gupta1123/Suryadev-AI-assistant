// Early-payment discount and late-payment interest, worked out from what SAP says was paid and when. Pure: no SAP, no database.
// Nothing here creates a note anywhere; it only says what a note would be, with the working.

export type Payment = { date: string; amount: number };

/** What one customer is entitled to / charged. Percentages are whole or two-decimal numbers, e.g. 2 means 2%. */
export type TermsRule = {
  /** Discount on money paid on or before the due date. */
  discountPercent: number;
  /** Simple interest per year on money paid after the due date (and on unpaid money past it). */
  interestPercent: number;
  /** Days after the due date with no interest. Interest then counts only the days beyond them. */
  graceDays: number;
};

export type LedgerInvoice = {
  invoiceNumber: string;
  customerNumber: string;
  customerName: string;
  invoiceDate: string | null;
  dueDate: string | null;
  invoiceAmount: number;
  /** Still to pay. */
  outstanding: number;
  payments: Payment[];
  /** Cleared in SAP by something other than a customer payment, e.g. a credit note or a cancellation. */
  settledOtherWay: boolean;
  /** A reason a person should look at this invoice before trusting the numbers, or null. */
  review: string | null;
  paymentTerms: string;
};

export type InvoiceStatus = 'paid_on_time' | 'paid_late' | 'part_paid' | 'not_due' | 'overdue' | 'settled_other' | 'no_due_date';

export type Assessment = {
  invoiceNumber: string;
  customerNumber: string;
  customerName: string;
  invoiceDate: string | null;
  dueDate: string | null;
  invoiceAmount: number;
  paidAmount: number;
  outstanding: number;
  lastPaymentDate: string | null;
  status: InvoiceStatus;
  /** Paid on or before the due date. */
  paidOnTime: number;
  /** Paid after the due date. */
  paidLate: number;
  /** Days the latest late payment was after the due date (no grace taken off). 0 if nothing was paid late. */
  lateDays: number;
  /** Days an unpaid balance is past the due date as of today (no grace taken off). 0 if not past due. */
  daysOverdue: number;
  review: string | null;
  paymentTerms: string;
  assigned: boolean;
  rule: TermsRule | null;
  /** Null when no rule is set for the customer. */
  discount: { amount: number; working: string; /** What could still be earned if the balance is paid by the due date. */ stillPossible: number } | null;
  interest: { charged: number; chargedWorking: string; estimate: number; estimateWorking: string } | null;
};

export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const rupees = (value: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(value) ? 0 : 2 }).format(value)}`;
const percent = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '')}%`;

export function interestOn(amount: number, ratePercent: number, days: number): number {
  return days > 0 ? (amount * ratePercent * days) / 100 / 365 : 0;
}

export function assess(invoice: LedgerInvoice, rule: TermsRule | null, today: string): Assessment {
  const due = invoice.dueDate;
  const payments = [...invoice.payments].sort((a, b) => a.date.localeCompare(b.date));
  const paid = round2(payments.reduce((sum, payment) => sum + payment.amount, 0));
  const onTime = due ? payments.filter((payment) => payment.date <= due) : [];
  const late = due ? payments.filter((payment) => payment.date > due) : [];
  const paidOnTime = round2(onTime.reduce((sum, payment) => sum + payment.amount, 0));
  const paidLate = round2(late.reduce((sum, payment) => sum + payment.amount, 0));
  const lateDays = late.length ? Math.max(...late.map((payment) => daysBetween(due!, payment.date))) : 0;
  const outstanding = invoice.outstanding > 0.5 ? round2(invoice.outstanding) : 0;
  const daysOverdue = outstanding > 0 && due && due < today ? daysBetween(due, today) : 0;

  const status: InvoiceStatus = invoice.settledOtherWay ? 'settled_other'
    : !due ? 'no_due_date'
      : outstanding === 0 ? (paidLate > 0 ? 'paid_late' : 'paid_on_time')
        : paid > 0 ? 'part_paid'
          : due >= today ? 'not_due' : 'overdue';

  let discount: Assessment['discount'] = null;
  let interest: Assessment['interest'] = null;
  if (rule && due && status !== 'settled_other') {
    const amount = round2((paidOnTime * rule.discountPercent) / 100);
    discount = {
      amount,
      working: amount > 0 ? `${rupees(paidOnTime)} paid by the due date × ${percent(rule.discountPercent)} = ${rupees(amount)}` : '',
      stillPossible: outstanding > 0 && due >= today ? round2((outstanding * rule.discountPercent) / 100) : 0,
    };
    const pieces = late.map((payment) => ({ payment, days: daysBetween(due, payment.date) - rule.graceDays }))
      .filter((piece) => piece.days > 0 && rule.interestPercent > 0);
    const charged = round2(pieces.reduce((sum, piece) => sum + interestOn(piece.payment.amount, rule.interestPercent, piece.days), 0));
    const estimateDays = outstanding > 0 ? daysBetween(due, today) - rule.graceDays : 0;
    const estimate = round2(outstanding > 0 && rule.interestPercent > 0 ? interestOn(outstanding, rule.interestPercent, estimateDays) : 0);
    interest = {
      charged,
      chargedWorking: pieces.map((piece) => `${rupees(piece.payment.amount)} × ${percent(rule.interestPercent)} × ${piece.days} ÷ 365`).join(' + '),
      estimate,
      estimateWorking: estimate > 0 ? `${rupees(outstanding)} × ${percent(rule.interestPercent)} × ${estimateDays} ÷ 365` : '',
    };
  }

  return {
    invoiceNumber: invoice.invoiceNumber, customerNumber: invoice.customerNumber, customerName: invoice.customerName,
    invoiceDate: invoice.invoiceDate, dueDate: due, invoiceAmount: round2(invoice.invoiceAmount), paidAmount: paid, outstanding,
    lastPaymentDate: payments.at(-1)?.date ?? null, status, paidOnTime, paidLate, lateDays, daysOverdue,
    review: invoice.review, paymentTerms: invoice.paymentTerms, assigned: rule !== null, rule, discount, interest,
  };
}
