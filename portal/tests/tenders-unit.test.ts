// Pure helpers for tenders (Client Acquisition, Phase 5): the vocabulary and move matrix
// match migrations 063-064, the band matches the SQL function on every combination tested,
// Kampala deadline and expiry states, per-currency values (never combined), the
// "Plan follow-ups" suggestion dates, file checks, and the input validation.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CRITERIA, DOCUMENT_CATEGORIES, LIBRARY_TYPES, LOSS_REASONS, MOVES, NO_BID_REASONS, REQUIREMENT_CATEGORIES,
  REQUIREMENT_STATUSES, SOURCES, STATUSES, SUBMISSION_METHODS, TEAM_ROLES, TENDER_TYPES, WIN_FACTORS, WITHDRAW_REASONS,
  FILE_TYPES, MAX_FILE_BYTES, moveAllowed,
} from "../lib/tenders/vocab.ts";
import { assessmentBand, assessmentGaps, readiness } from "../lib/tenders/assessment.ts";
import { closesState, deadlineState, expiryState, kampalaDate, suggestFollowUps } from "../lib/tenders/dates.ts";
import { displayValue, formatCurrencyTotals, listTotals } from "../lib/tenders/values.ts";
import { extensionMatches, inspectFile, safeFileName, zipEntries } from "../lib/tenders/files.ts";
import {
  EDITABLE_KEYS, validateDecision, validateLibraryMeta, validateMove, validateOutcome, validateRatings, validateRecommendation,
  validateRequirement, validateSubmission, validateTeam, validateTenderCreate, validateTenderEdit,
} from "../lib/tenders/validate.ts";
import { validateLinks } from "../lib/activities/validate.ts";

const sql = (f: string) => readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), "utf8");
const M063 = sql("063_tenders");
const M064 = sql("064_tender_documents");
const M065 = sql("065_tender_functions");
/** The quoted values in the first `<column> ... IN (...)` CHECK found after `anchor`. */
function checkList(src: string, anchor: string): string[] {
  const at = src.indexOf(anchor);
  assert.ok(at >= 0, `anchor ${anchor}`);
  const open = src.indexOf("(", src.indexOf(" IN (", at) + 3);
  let depth = 0, end = open;
  for (; end < src.length; end++) {
    if (src[end] === "(") depth++;
    if (src[end] === ")" && --depth === 0) break;
  }
  return [...src.slice(open, end).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}
const values = (l: readonly { value: string }[]) => l.map((o) => o.value);
const ORG = "11111111-1111-4111-8111-111111111111";

test("vocabulary matches the CHECK constraints in migrations 063 and 064", () => {
  assert.deepEqual(values(TENDER_TYPES), checkList(M063, "tender_type TEXT NOT NULL"));
  assert.deepEqual(values(SOURCES), checkList(M063, "source TEXT NOT NULL"));
  assert.deepEqual(values(STATUSES), checkList(M063, "status TEXT NOT NULL DEFAULT 'identified'"));
  assert.deepEqual(values(SUBMISSION_METHODS), checkList(M063, "submission_method TEXT NULL"));
  assert.deepEqual(values(TEAM_ROLES), checkList(M063, "team_role TEXT NOT NULL"));
  assert.deepEqual(values(NO_BID_REASONS), checkList(M063, "WHEN 'no_bid' THEN status_reason"));
  assert.deepEqual(values(LOSS_REASONS), checkList(M063, "WHEN 'not_awarded' THEN status_reason"));
  assert.deepEqual(values(WITHDRAW_REASONS), checkList(M063, "WHEN 'withdrawn' THEN status_reason"));
  const nb = M065.slice(M065.indexOf("tender_no_bid_reasons()\nRETURNS"), M065.indexOf("$$;", M065.indexOf("tender_no_bid_reasons()\nRETURNS")));
  assert.deepEqual(values(NO_BID_REASONS), [...nb.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  const wf = M063.slice(M063.indexOf("win_factors <@ ARRAY["), M063.indexOf("]::text[]", M063.indexOf("win_factors <@ ARRAY[")));
  assert.deepEqual(values(WIN_FACTORS), [...wf.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...CRITERIA], checkList(M064, "criterion TEXT NOT NULL"));
  assert.deepEqual(values(REQUIREMENT_CATEGORIES), checkList(M064, "TABLE IF NOT EXISTS public.tender_requirements"));
  assert.deepEqual(values(REQUIREMENT_STATUSES), checkList(M064, "status TEXT NOT NULL DEFAULT 'pending'"));
  assert.deepEqual(values(LIBRARY_TYPES), checkList(M064, "doc_type TEXT NOT NULL"));
  assert.deepEqual(values(DOCUMENT_CATEGORIES), checkList(M064, "TABLE IF NOT EXISTS public.tender_documents"));
  const mimes = M064.slice(M064.indexOf("VALUES ('tender-documents'"), M064.indexOf("ON CONFLICT (id)"));
  assert.deepEqual(Object.keys(FILE_TYPES).sort(), [...mimes.matchAll(/'([a-z]+\/[a-z0-9.+-]+)'/g)].map((m) => m[1]).sort());
  assert.match(mimes, new RegExp(`${MAX_FILE_BYTES}`));
  // The move matrix is the SQL function, line for line.
  for (const [from, list] of Object.entries(MOVES)) {
    const line = M063.split("\n").find((l) => l.includes(`WHEN '${from}' THEN p_to IN`))!;
    assert.deepEqual([...list], [...line.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).slice(1), from);
  }
  assert.equal(moveAllowed("identified", "preparing"), false);
  assert.equal(moveAllowed("awarded", "submitted"), false);
  // The editable keys are the database's list.
  const keys = M065.slice(M065.indexOf("tender_editable_keys()\nRETURNS"), M065.indexOf("$$;", M065.indexOf("tender_editable_keys()\nRETURNS")));
  assert.deepEqual([...EDITABLE_KEYS].sort(), [...keys.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort());
});

test("band: the TypeScript mirror agrees with tender_assessment_band() in PGlite", async () => {
  const { createDb } = await import("./helpers/db.mjs");
  const db = await createDb({ upTo: "064_tender_documents.sql" });
  const options = { pass: ["pass", "fail", "unknown"], strong: ["strong", "partial", "weak", "unknown"] };
  const cases: Record<string, string>[] = [{}];
  // Deterministic spread of combinations, including the boundaries (5 vs 6 unknown).
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  for (let i = 0; i < 300; i++) {
    const c: Record<string, string> = {};
    for (const k of CRITERIA) {
      const list = k === "services_match" || k === "eligibility" || k === "mandatory_documents_available" || k === "deadline_feasible" ? options.pass : options.strong;
      const pick = rnd(list.length + 1);
      if (pick < list.length) c[k] = list[pick];
    }
    cases.push(c);
  }
  const seen = new Set<string>();
  for (const c of cases) {
    const { rows } = await db.query("SELECT public.tender_assessment_band($1::jsonb) b", [JSON.stringify(c)]);
    const b = (rows[0] as { b: string }).b;
    assert.equal(assessmentBand(c), b, JSON.stringify(c));
    seen.add(b);
  }
  assert.deepEqual([...seen].sort(), ["blocked", "favourable", "insufficient", "mixed"]);
  assert.deepEqual(assessmentGaps([{ criterion: "risk", rating: "unknown" }], null), ["9 criteria not rated", "1 unknown without a note", "no recommendation"]);
  assert.deepEqual(readiness(0, 0), { mandatoryTotal: 0, mandatoryReady: 0, ready: true, label: "No mandatory items" });
  assert.equal(readiness(5, 3).label, "3 of 5 mandatory ready");
  assert.equal(readiness(5, 3).ready, false);
});

test("Kampala deadline states: midnight boundary, today, tomorrow, within 7 days, passed", () => {
  const now = new Date("2026-12-16T20:30:00Z"); // 23:30 Kampala on 16 Dec
  assert.equal(kampalaDate("2026-12-16T21:30:00Z"), "2026-12-17", "00:30 Kampala is the next day");
  assert.deepEqual(deadlineState("2026-12-16T21:00:00Z", "Submission", now), { tone: "soon", text: "Submission tomorrow 00:00", days: 1 });
  assert.equal(deadlineState("2026-12-16T20:45:00Z", "Submission", now)!.text, "Submission today 23:45");
  assert.equal(deadlineState("2026-12-16T20:00:00Z", "Submission", now)!.tone, "passed");
  assert.equal(deadlineState("2026-12-23T07:00:00Z", "Submission", now)!.tone, "soon");
  assert.equal(deadlineState("2026-12-24T07:00:00Z", "Submission", now)!.tone, "later");
  assert.equal(deadlineState(null), null);
  assert.equal(closesState("2026-12-18T09:00:00Z", "Clarifications", now)!.text, "Clarifications close in 2 days");
  assert.equal(expiryState("2026-12-15", "2026-12-16")!.tone, "expired");
  assert.equal(expiryState("2026-12-16", "2026-12-16")!.text, "Expires today");
  assert.equal(expiryState("2027-01-10", "2026-12-16")!.text, "Expires in 25 days");
  assert.equal(expiryState("2027-03-10", "2026-12-16")!.tone, "ok");
  assert.equal(expiryState(null, "2026-12-16"), null);
});

test("Plan follow-ups: suggestion dates in Kampala, never in the past, only for the right statuses", () => {
  const now = new Date("2026-12-16T06:00:00Z");
  const s = suggestFollowUps({
    status: "preparing", clarification_deadline_at: "2026-12-20T07:00:00Z", site_visit_at: "2026-12-18T07:30:00Z",
    internal_review_due_on: "2026-12-22", submission_deadline_at: "2026-12-24T21:30:00Z",
  }, now);
  assert.deepEqual(s.map((x) => [x.key, x.due_on, x.due_time]), [
    ["clarifications", "2026-12-18", null], ["site_visit", "2026-12-18", "10:30"], ["internal_review", "2026-12-22", null],
    ["submit", "2026-12-24", null], // deadline 00:30 on 25 Dec Kampala -> the day before
  ]);
  const past = suggestFollowUps({ status: "preparing", clarification_deadline_at: "2026-12-17T07:00:00Z" }, now);
  assert.equal(past[0].due_on, "2026-12-16", "two days before would be in the past: today instead");
  assert.deepEqual(suggestFollowUps({ status: "submitted", submitted_at: "2026-12-10T08:00:00Z" }, now).map((x) => [x.key, x.due_on]), [["decision", "2026-12-24"]]);
  assert.deepEqual(suggestFollowUps({ status: "awarded", registration_valid_until: "2027-12-31" }, now).map((x) => [x.key, x.due_on]), [["renewal", "2027-12-01"]]);
  assert.deepEqual(suggestFollowUps({ status: "no_bid", submission_deadline_at: "2027-01-01T07:00:00Z" }, now), []);
});

test("values: per currency, never combined; display order awarded > bid > estimate", () => {
  const rows = [
    { status: "preparing", estimated_value: 1000000, estimated_currency: "UGX" },
    { status: "assessing", estimated_value: "250.50", estimated_currency: "USD" },
    { status: "identified" },
    { status: "submitted", bid_value: 900, bid_currency: "USD" },
    { status: "evaluation", bid_value: 5000000, bid_currency: "UGX" },
    { status: "awarded", awarded_value: 1, awarded_currency: "USD" },
  ];
  const t = listTotals(rows);
  assert.deepEqual(t.openEstimated, { UGX: 1000000, USD: 250.5, counted: 2, withoutValue: 1 });
  assert.deepEqual(t.submittedBids, { UGX: 5000000, USD: 900, counted: 2, withoutValue: 0 });
  assert.equal(formatCurrencyTotals(t.openEstimated), "UGX 1,000,000 · USD 250.50");
  assert.equal(formatCurrencyTotals({ UGX: 0, USD: 0, counted: 0, withoutValue: 3 }), "None");
  assert.deepEqual(displayValue({ status: "awarded", awarded_value: 10, awarded_currency: "USD", bid_value: 9, bid_currency: "USD" }), { text: "USD 10", kind: "awarded" });
  assert.equal(displayValue({ status: "preparing", estimated_value: 5, estimated_currency: "UGX" }).kind, "estimate");
  assert.equal(displayValue({ status: "preparing" }).text, "Not known");
});

test("file checks: signatures, extension, macro parts, safe names", () => {
  const pdf = new Uint8Array(Buffer.from("%PDF-1.4 test"));
  const ok = inspectFile(pdf, "application/pdf", "a.pdf");
  assert.equal(ok.ok, true);
  assert.equal(inspectFile(pdf, "application/pdf", "a.exe").ok, false);
  assert.equal(inspectFile(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg", "a.jpeg").ok, true);
  assert.equal(inspectFile(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/png", "a.png").ok, false);
  assert.equal(inspectFile(pdf, "application/x-msdownload", "a.exe").ok, false);
  assert.equal(inspectFile(new Uint8Array(0), "application/pdf", "a.pdf").ok, false);
  assert.equal(inspectFile(new Uint8Array(Buffer.from("PK\x03\x04garbage")), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "a.docx").ok, false);
  assert.equal(zipEntries(new Uint8Array(10)), null);
  assert.equal(extensionMatches("Report.PDF", "application/pdf"), true);
  assert.equal(extensionMatches("report.docm", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), false);
  assert.equal(safeFileName("../../etc/passwd", "application/pdf"), "passwd.pdf");
  assert.equal(safeFileName("Tender – Bid (final).PDF", "application/pdf"), "Tender-Bid-final.pdf");
  assert.equal(safeFileName("....", "image/png"), "document.png");
  assert.match(safeFileName("x".repeat(300), "application/pdf"), /^x{100}\.pdf$/);
});

test("validation: create, edit, ratings, recommendation, decision, moves, submission, outcome, requirements, team, library", () => {
  const c = validateTenderCreate({ tender_type: "rfq", title: "Photo RFQ", organization_id: ORG, source: "referral",
    lead_business: "academy", submission_deadline_at: "2027-01-10T10:00", estimated_value: "1,000", estimated_currency: "USD" });
  assert.ok(c.ok);
  if (c.ok) {
    assert.equal(c.value.submission_deadline_at, "2027-01-10T10:00:00+03:00");
    assert.equal(c.value.value_basis, "our_estimate");
    assert.deepEqual(c.value.businesses, [{ business: "academy", is_lead: true, services: null }]);
  }
  const bad = validateTenderCreate({ tender_type: "x", title: "a", source: "scraper", organization_id: "nope" });
  assert.equal(bad.ok, false);
  if (!bad.ok) for (const m of [/type of tender/, /title/, /came from/, /issuing organisation/, /lead business/]) assert.ok(bad.errors.some((e) => m.test(e)), String(m));
  const two = validateTenderCreate({ tender_type: "rfq", title: "T two", organization_id: ORG, source: "other",
    businesses: [{ business: "academy", is_lead: true }, { business: "creative_hub", is_lead: "true" }] });
  assert.ok(!two.ok && two.errors.includes("Choose exactly one lead business."));
  const pair = validateTenderEdit({ bid_value: "100", bid_currency: "USD", expected_cost: "50", cost_currency: "UGX" });
  assert.ok(!pair.ok && pair.errors.includes("Enter the expected cost in the bid currency."));
  const clear = validateTenderEdit({ estimated_value: "", estimated_currency: "" });
  assert.ok(clear.ok && clear.value.value_basis === "unknown");
  assert.equal(validateTenderEdit({ status: "awarded" }).ok, false);
  assert.equal(validateTenderEdit({ submission_deadline_at: "2027-01-10T10:00:00Z" }).ok, true);
  assert.equal(validateRatings({ eligibility: { rating: "strong" } }).ok, false);
  assert.equal(validateRatings({ risk: { rating: "weak", note: "Late payer" } }).ok, true);
  assert.equal(validateRecommendation("bid", "Fine idea", "blocked").ok, false);
  assert.equal(validateRecommendation("bid", "We will partner locally to meet it.", "blocked").ok, true);
  assert.equal(validateDecision("no_bid", "location", "Too far away").ok, true);
  assert.equal(validateDecision("no_bid", "price", "Too far away").ok, false);
  assert.equal(validateMove("decision_pending", "assessing", {}).ok, false);
  assert.equal(validateMove("screening", "dismissed", { reason: "not_eligible", note: "Needs a licence" }).ok, true);
  assert.equal(validateMove("preparing", "withdrawn", { reason: "other", note: "Short" }).ok, false);
  const now = new Date("2026-12-16T09:00:00Z");
  assert.equal(validateSubmission({ submission_method: "email", submitted_at: "2026-12-16T13:00" }, now).ok, false);
  assert.equal(validateSubmission({ submission_method: "email", submitted_at: "2026-12-16T11:00" }, now).ok, true);
  assert.equal(validateOutcome({ outcome: "awarded", outcome_on: "2026-12-16", win_factors: "price" }, "2026-12-16").ok, true);
  assert.equal(validateOutcome({ outcome: "awarded", outcome_on: "2026-12-17", win_factors: "price" }, "2026-12-16").ok, false);
  assert.equal(validateOutcome({ outcome: "not_awarded", outcome_on: "2026-12-16" }, "2026-12-16").ok, false);
  assert.equal(validateRequirement({ category: "security_or_bond", description: "Performance bond" }, true).ok, true);
  assert.equal(validateRequirement({ status: "not_applicable", status_note: "n/a" }, false).ok, false);
  assert.equal(validateTeam(Array.from({ length: 16 }, (_, i) => ({ profile_id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, team_role: "other" }))).ok, false);
  assert.equal(validateLibraryMeta({ doc_type: "tin", title: "TIN certificate", business: "group" }, true).ok, true);
  assert.equal(validateLibraryMeta({ doc_type: "ppda", title: "PPDA" }, true).ok, false);
  assert.equal(validateLibraryMeta({ doc_type: "tin", title: "TIN", issued_on: "2026-01-02", expires_on: "2026-01-01" }, true).ok, false);
  // Activities accept tender links; the 20-link limit counts them.
  const links = validateLinks({ tenders: [ORG], contacts: Array.from({ length: 20 }, () => crypto.randomUUID()) });
  assert.ok(!links.ok && links.errors[0].includes("at most 20"));
  assert.deepEqual((validateLinks({ tenders: ORG }) as { ok: true; value: { tenders: string[] } }).value.tenders, [ORG]);
});
