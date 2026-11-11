// What a client still owes on each open invoice, for the dashboard.
// An invoice's own status and due date are not enough: a part-paid invoice is
// past its due date but only its remaining balance is owed, and an invoice
// whose settled payments cover the total is not open at all.
import { fromMinor, outstandingMinor } from "./payments.ts";

export type OpenInvoiceInput = {
  id: string;
  invoice_number: string | null;
  status: string;
  total: number | string;
  currency?: string | null;
  due_date: string | null;
};

export type SettledPayment = { invoice_id: string; amount: number | string };

export type OpenInvoice = OpenInvoiceInput & {
  /** total minus settled payments, never below zero */
  balance: number;
  /** settled payments recorded against this invoice */
  paid: number;
  partPaid: boolean;
  /** balance is still owed and the due date has passed (or staff marked it overdue) */
  overdue: boolean;
};

export function openInvoices(
  invoices: OpenInvoiceInput[],
  settled: SettledPayment[],
  today: string
): OpenInvoice[] {
  const byInvoice = new Map<string, Array<number | string>>();
  for (const p of settled) {
    const list = byInvoice.get(p.invoice_id) ?? [];
    list.push(p.amount);
    byInvoice.set(p.invoice_id, list);
  }
  const out: OpenInvoice[] = [];
  for (const inv of invoices) {
    const amounts = byInvoice.get(inv.id) ?? [];
    const minor = outstandingMinor(inv.total, amounts);
    if (!Number.isFinite(minor) || minor <= 0) continue; // fully paid (or unusable): nothing to pay
    const balance = fromMinor(minor);
    const paid = Number(inv.total) - balance;
    out.push({
      ...inv,
      balance,
      paid: amounts.length ? paid : 0,
      partPaid: amounts.length > 0,
      overdue: inv.status === "overdue" || (!!inv.due_date && inv.due_date < today),
    });
  }
  return out;
}
