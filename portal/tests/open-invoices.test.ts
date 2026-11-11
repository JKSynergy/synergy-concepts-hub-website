// Client dashboard: what is still owed on an invoice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openInvoices } from "../lib/finance/open-invoices.ts";

const inv = (over: Record<string, unknown> = {}) => ({
  id: "i1", invoice_number: "SCH-2026-0008", status: "sent", total: 1_500_000, currency: "UGX", due_date: "2026-10-20", ...over,
});

test("unpaid invoice past its due date is overdue for the full total", () => {
  const [r] = openInvoices([inv()], [], "2026-11-11");
  assert.equal(r.balance, 1_500_000);
  assert.equal(r.overdue, true);
  assert.equal(r.partPaid, false);
});

test("part-paid invoice shows the remaining balance, not the total", () => {
  const [r] = openInvoices([inv({ status: "partially paid" })], [{ invoice_id: "i1", amount: 1_000_000 }], "2026-11-11");
  assert.equal(r.balance, 500_000);
  assert.equal(r.paid, 1_000_000);
  assert.equal(r.partPaid, true);
  assert.equal(r.overdue, true); // balance is genuinely late
});

test("an invoice covered by settled payments is not open, whatever its stored status says", () => {
  assert.deepEqual(openInvoices([inv({ status: "overdue" })], [{ invoice_id: "i1", amount: 1_500_000 }], "2026-11-11"), []);
  assert.deepEqual(openInvoices([inv({ status: "partially paid" })], [{ invoice_id: "i1", amount: "1000000" }, { invoice_id: "i1", amount: "500000" }], "2026-11-11"), []);
});

test("payments on another invoice do not count", () => {
  const [r] = openInvoices([inv()], [{ invoice_id: "other", amount: 1_500_000 }], "2026-11-11");
  assert.equal(r.balance, 1_500_000);
});

test("not yet due is not overdue; staff-marked overdue stays overdue", () => {
  assert.equal(openInvoices([inv({ due_date: "2026-12-01" })], [], "2026-11-11")[0].overdue, false);
  assert.equal(openInvoices([inv({ status: "overdue", due_date: "2026-12-01" })], [], "2026-11-11")[0].overdue, true);
});

test("USD invoices keep cents and their own currency", () => {
  const [r] = openInvoices([inv({ total: "100.50", currency: "USD" })], [{ invoice_id: "i1", amount: "40.25" }], "2026-11-11");
  assert.equal(r.balance, 60.25);
  assert.equal(r.currency, "USD");
});
