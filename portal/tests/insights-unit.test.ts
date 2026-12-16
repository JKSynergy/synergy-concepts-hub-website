// Pure helpers for /admin/insights (Client Acquisition, Phase 7): periods (Kampala days, Uganda
// financial year from 1 July), filter parsing from untrusted query strings, rate display with
// numerator and denominator, per-currency sums, CSV with formula-injection protection, and
// the section list matching record_report_export's fixed list in migration 071.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { financialYearStart, filtersQuery, isDay, parseFilters, periodRange } from "../lib/insights/filters.ts";
import { currencyList, rateText, sumByCurrency, type ReportRow } from "../lib/insights/format.ts";
import { csvCell, toCsv } from "../lib/insights/csv.ts";
import {
  ADMIN_ONLY_SECTIONS, SECTION_KEYS, auditFilters, exportFileName, isSectionKey, sectionCall, sectionCsv, withInvoicedTotals,
} from "../lib/insights/sections.ts";

const migration = readFileSync(new URL("../supabase/migrations/071_reports.sql", import.meta.url), "utf8");

test("financial year starts on 1 July (Q3)", () => {
  assert.equal(financialYearStart("2026-12-16"), "2026-07-01");
  assert.equal(financialYearStart("2026-07-01"), "2026-07-01");
  assert.equal(financialYearStart("2026-06-30"), "2025-07-01");
  assert.equal(financialYearStart("2027-01-01"), "2026-07-01");
});

test("preset periods end today and start where expected", () => {
  assert.deepEqual(periodRange("month", "2026-12-16"), { from: "2026-12-01", to: "2026-12-16" });
  assert.deepEqual(periodRange("quarter", "2026-12-16"), { from: "2026-10-01", to: "2026-12-16" });
  assert.deepEqual(periodRange("quarter", "2026-01-31"), { from: "2026-01-01", to: "2026-01-31" });
  assert.deepEqual(periodRange("fytd", "2026-03-05"), { from: "2025-07-01", to: "2026-03-05" });
  assert.deepEqual(periodRange("last12", "2026-12-16"), { from: "2026-01-01", to: "2026-12-16" });
  assert.deepEqual(periodRange("last12", "2026-03-31"), { from: "2025-04-01", to: "2026-03-31" });
});

test("filters from untrusted query strings are safe", () => {
  const today = "2026-12-16";
  const d = parseFilters({}, today, false);
  assert.deepEqual([d.period, d.from, d.to, d.business, d.owner, d.dimension, d.error], ["fytd", "2026-07-01", today, null, null, "business", null]);
  const bad = parseFilters({ period: "'; drop", business: "nope", dimension: "owner_id", owner: "x" }, today, true);
  assert.deepEqual([bad.period, bad.business, bad.dimension, bad.owner], ["fytd", null, "business", null]);
  const uuid = "8C1E1F7A-0000-4000-8000-000000000001";
  assert.equal(parseFilters({ owner: uuid }, today, true).owner, uuid.toLowerCase(), "administrators may filter by owner");
  assert.equal(parseFilters({ owner: uuid }, today, false).owner, null, "staff cannot");
  const c = parseFilters({ period: "custom", from: "2026-02-01", to: "2026-02-28", business: "academy", dimension: "source" }, today, false);
  assert.deepEqual([c.period, c.from, c.to, c.business, c.dimension, c.error], ["custom", "2026-02-01", "2026-02-28", "academy", "source", null]);
  for (const [from, to, msg] of [["2026-02-30", "2026-03-01", /YYYY-MM-DD/], ["2026-03-01", "2026-02-01", /on or before/],
    ["2010-01-01", "2026-01-01", /five years/], [undefined, "2026-01-01", /YYYY-MM-DD/]] as const) {
    const e = parseFilters({ period: "custom", from, to }, today, false);
    assert.match(e.error ?? "", msg);
    assert.deepEqual([e.period, e.from], ["fytd", "2026-07-01"], "falls back to the financial year");
  }
  assert.equal(isDay("2024-02-29"), true);
  assert.equal(isDay("2026-02-29"), false);
  assert.equal(parseFilters({ business: ["academy", "x"] }, today, false).business, "academy", "first of repeated values");
});

test("filter query strings carry only known keys", () => {
  const f = parseFilters({ period: "custom", from: "2026-02-01", to: "2026-02-28", business: "academy", evil: "1" }, "2026-12-16", false);
  assert.equal(filtersQuery(f), "period=custom&from=2026-02-01&to=2026-02-28&business=academy");
  assert.equal(filtersQuery(parseFilters({}, "2026-12-16", false)), "period=fytd");
});

test("rates always show numerator and denominator; small numbers get no percentage (R7)", () => {
  assert.equal(rateText(12, 31), "12 of 31 (39%)");
  assert.equal(rateText(2, 3), "2 of 3 (n too small)");
  assert.equal(rateText(0, 5), "0 of 5 (0%)");
  assert.equal(rateText(0, 0), "none yet");
  assert.equal(rateText(null, null), "none yet");
});

test("amounts are summed per currency only, never combined", () => {
  const r = (currency: string | null, amount: number, n = 1) => ({ metric: "x", currency, amount, n }) as unknown as ReportRow;
  const s = sumByCurrency([r("USD", 100), r("UGX", 1000), r("UGX", "500" as unknown as number), r(null, 99)]);
  assert.deepEqual(s, [{ currency: "UGX", amount: 1500, n: 2 }, { currency: "USD", amount: 100, n: 1 }]);
  assert.match(currencyList(s), /^UGX .*1,500.* · .*100/);
  assert.equal(currencyList([], "None"), "None");
});

test("CSV: formula-injection cells are neutralised; quoting; numbers stay numbers", () => {
  for (const bad of ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", "\tx", "\rx"]) {
    assert.ok(csvCell(bad).replace(/^"/, "").startsWith("'"), JSON.stringify(bad));
  }
  assert.equal(csvCell("Acme, Ltd"), '"Acme, Ltd"');
  assert.equal(csvCell('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvCell("=1,2"), `"'=1,2"`);
  assert.equal(csvCell(-5), "-5", "a negative number is a number, not a formula");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(Number.NaN), "");
  const doc = toCsv(["A", "B"], [["x", 1], ["=bad", null]]);
  assert.ok(doc.startsWith("﻿A,B\r\n"));
  assert.ok(doc.endsWith("'=bad,\r\n"));
});

test("sections match the export allow-list in 071; won versus invoiced is admin only", () => {
  const list = migration.match(/p_report NOT IN \(([^)]+)\)/)?.[1] ?? "";
  const keys = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(keys, [...SECTION_KEYS].sort());
  assert.deepEqual([...ADMIN_ONLY_SECTIONS], ["won_vs_invoiced"]);
  assert.equal(isSectionKey("pipeline"), true);
  assert.equal(isSectionKey("users"), false);
  assert.equal(isSectionKey("__proto__"), false);
});

test("section calls and audit filters use only the keys the database accepts", () => {
  const allowed = migration.match(/k NOT IN \(([^)]+)\)/)?.[1] ?? "";
  const ok = new Set([...allowed.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  const uuid = "8c1e1f7a-0000-4000-8000-000000000001";
  const f = parseFilters({ period: "month", business: "academy", owner: uuid, dimension: "sector" }, "2026-12-16", true);
  for (const k of SECTION_KEYS) {
    const { fn, args } = sectionCall(k, f);
    assert.match(migration, new RegExp(`FUNCTION public\\.${fn}\\(`), fn);
    for (const a of Object.keys(args)) assert.match(a, /^p_/);
    for (const a of Object.keys(auditFilters(k, f))) assert.ok(ok.has(a), `${k}: ${a}`);
    assert.match(exportFileName(k, f), /^insights-[a-z-]+-academy-[0-9a-z_-]+\.csv$/);
  }
  assert.equal(sectionCall("activity", f).args.p_owner, uuid);
  assert.equal(sectionCall("funnel", f).args.p_dimension, "sector");
  assert.deepEqual(auditFilters("pipeline", f), { business: "academy" });
});

test("CSV rows carry labels and numbers, never contact details", () => {
  const f = parseFilters({}, "2026-12-16", false);
  const rows = [{ metric: "outcome", dim1: "won", dim2: "price", currency: "UGX", n: 2, amount: "1500000", num: null, den: null,
    median_days: null, avg_days: null, ref_id: null }] as ReportRow[];
  const out = sectionCsv("outcomes", rows, f);
  assert.deepEqual(out.rows[0], ["Outcome", "Won", "Price", "UGX", 2, 1500000, null, null, null, null]);
  const closed = sectionCsv("outcomes", [{ ...rows[0], dim1: "closed", dim2: "withdrawn", currency: null, amount: null }], f);
  assert.deepEqual(closed.rows[0].slice(0, 3), ["Outcome", "Closed without decision", "Withdrawn"]);
  assert.ok(!out.headers.some((h) => /mail|phone|contact/i.test(h)));
  const rates = sectionCsv("stage_rates", [{ business: "academy", stage: "opened", stage_position: 1, won: 20, lost: 0,
    closed_without_decision: 1, still_open: 2, decided: 20, rate: "1.0000", ci_lower: "0.8389", ci_upper: "1.0000", eligible: true, reason: null }], f);
  assert.equal(rates.headers[4], "Decided (denominator)");
  assert.equal(rates.rows[0][10], "yes");
});

test("won versus invoiced export: invoiced means not cancelled (issued + draft), per currency, with its parts", () => {
  const f = parseFilters({}, "2026-12-16", true);
  const row = (metric: string, currency: string | null, n: number, amount: number | null, ref: string, dim1: string | null = null) =>
    ({ metric, dim1, dim2: null, currency, n, amount, num: null, den: null, median_days: null, avg_days: null, ref_id: ref }) as ReportRow;
  const rows = [
    row("won", "UGX", 1, 1000000, "o1", "OPP-2026-0001"), row("won", "USD", 0, 500, "o2", "OPP-2026-0002"),
    row("invoiced", "UGX", 2, 500000, "o1"), row("draft_invoices", "UGX", 1, 250000.5, "o1"), row("invoiced", "USD", 1, 50, "o1"),
  ];
  const out = withInvoicedTotals(rows);
  assert.deepEqual(out.map((r) => [r.metric, r.dim1, r.currency, r.n, r.amount]), [
    ["won", "OPP-2026-0001", "UGX", 1, 1000000],
    ["invoiced_total", "OPP-2026-0001", "UGX", 3, 750000.5],
    ["invoiced", "OPP-2026-0001", "UGX", 2, 500000],
    ["draft_invoices", "OPP-2026-0001", "UGX", 1, 250000.5],
    ["invoiced_total", "OPP-2026-0001", "USD", 1, 50],
    ["invoiced", "OPP-2026-0001", "USD", 1, 50],
    ["won", "OPP-2026-0002", "USD", 0, 500],
  ]);
  const csv = sectionCsv("won_vs_invoiced", rows, f);
  assert.equal(csv.rows[1][0], "Invoiced, not cancelled (issued + draft)");
  assert.equal(csv.rows[1][1], "OPP-2026-0001");
});
