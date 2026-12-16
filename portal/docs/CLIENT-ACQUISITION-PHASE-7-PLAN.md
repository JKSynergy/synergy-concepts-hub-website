# Client Acquisition: Phase 7 Plan, Dashboards and Reporting

**Status: plan approved; implementation not yet authorised.**

- **Plan approval (16 Dec 2026):** the owner approved decisions R1–R18 as recommended, with the R6 refinement in
  §8.2.1, and decided Q1–Q7 (§18). Migration 072 (exchange rates) is **excluded** (Q1).
- **Implementation authorisation: not given.** Approving the plan does not authorise building it. No migration,
  report function, page, dashboard card, navigation link, export route, seed script or DEV database change may be
  made until the owner gives a separate go-ahead. Work then follows the DEV-only rules in §16.
- Nothing in this plan has been built, migrated or changed in any database.

Roadmap scope (architecture §E): *pipeline cards on `/admin`, forecast and conversion by division, sector and
source, win/loss reasons, activity volume; CSV export like `/admin/reports`.* This plan also covers what Phases 3, 5
and 6 set aside for Phase 7 (§1.3).

---

## 1. Current architecture and repository findings

### 1.1 Repository state (checked 16 Dec 2026)

| Item | Finding |
|---|---|
| Current branch | `portal/client-acquisition-phase-6`; head `c387ec7` "fix(portal): Phase 6 runner apply-time checks and record update" |
| Working tree | Clean apart from this plan and the local `.claude/` preview settings (never committed) |
| Phases 1–6 lineage | All local and unpushed. No Client Acquisition branch exists on the remote |
| Latest migration | `070_proposal_documents.sql`. 051–070 are applied on DEV only; production has none of them |
| Phase 6 record | `docs/CLIENT-ACQUISITION-PHASE-6.md`. Full suite 1047/1047; DEV verify-only 64/64; role checks 94/94 |
| DEV data | Very small: 4 opportunities, 4 sales leads, 6 activities, 2 tenders, 2 proposals, 19 opportunity history rows. DEV runs Postgres 17 |

**Recommended branch:** `portal/client-acquisition-phase-7`, created from `c387ec7` (check that it has not moved
first). As with Phases 5 and 6, this plan becomes the first commit of the new branch once approved; until then it
stays uncommitted.

### 1.2 Checked: what the reports can draw on

Every table below already exists. Phase 7 needs **no new business tables** (§5).

| Source | Facts that matter for reporting |
|---|---|
| `sales_leads` (054) | `source` (10 values), `status` with `status_reason` (disqualification reasons), `created_at`, `qualified_at`, `owner_id`, `organization_id`; businesses in `sales_lead_businesses` (one primary) |
| `organizations` (052) | `sector` (13 values), `lead_source`, `district`, `kind` |
| `opportunities` (057) | `business`, `stage` and generated `outcome` (open, won, lost, closed), `outcome_reason` (fixed lists for won, lost and closed), `value_status` with `estimated_value` / `confirmed_value` and **one `currency` (UGX or USD)**, `expected_close_on`, `actual_close_on`, `owner_id`, `sales_lead_id`, `created_at` |
| `opportunity_history` (057) | Timestamped `stage_changed`, `reopened`, `value_changed`, `owner_changed`, `close_date_changed` events with from/to stages and values. Indexed by `(opportunity_id, created_at)` |
| `activities`, `activity_links` (060) | `kind` (call, meeting, email, note, task, other), `direction`, `status` (planned, completed, cancelled), `owner_id`, `business`, `due_on`, `occurred_at`, `completed_at`; links to organisation, contact, lead, opportunity and (066) tender |
| `tenders`, `tender_history`, `tender_businesses` (063–065) | 16 statuses, `decision` (bid, no_bid), `decided_at`, `submitted_at`, `submission_deadline_at`, `status_reason`, `win_factors`, `source`, `tender_type`, estimated, bid and awarded values **each with its own currency**, `related_opportunity_id`, `origin_lead_id` |
| `company_documents` (064) | Library documents with expiry dates |
| `proposals`, `proposal_versions`, `proposal_history` (067) | `doc_type`, `business`, `status`, frozen version totals and `currency`, history timestamps for submitted, approved, sent, accepted, declined |
| `projects`, `service_agreements`, `bookings` (069) | Nullable `opportunity_id` / `proposal_id` links, set only by the handover or the booking link |
| `invoices`, `payments` | Finance data. Invoices carry `currency` (default UGX) and `project_id`. Readable by **admin and finance only** (`invoices_select_visible`, migration 012). Staff cannot read them |

### 1.3 Earlier commitments Phase 7 must honour

| Source | Commitment |
|---|---|
| Phase 3 plan §7 | Every total is **per currency and never converted**. Pipeline figures are labelled **"estimates, not revenue"**; revenue comes only from invoices and payments. Weighted pipeline was refused in Phase 3 (P8) because a probability per stage is an invented number |
| Phase 3 plan §7.3 | A combined figure across currencies needs an administrator-entered, dated, append-only `exchange_rates` table, with no automatic feed and no hard-coded rate. Proposed for Phase 7 |
| Phase 3 plan §9 | "Phase 7 may compare won value with invoiced value, read-only" |
| Phase 5 plan §15 | Tender reports: counts by status, type, sector, business, source and month; bid rate; win rate by count; no-bid and loss reasons; win factors; time to decision and to submission; late submissions; lapsed deadlines; library documents expiring in 30 and 60 days; supplier registrations. **Tender and sales pipelines are shown side by side and never summed. A tender linked to an opportunity is shown once.** No denormalised reporting tables |
| Phase 6 plan §15 | Nothing weighted, converted or forecast in Phase 6; dashboards are Phase 7 |
| Architecture §D.2 | Pure logic (forecast, rules) in `lib/…` and unit-tested |
| Architecture §D.3 | No new cron jobs without a separate decision (scheduled reports are excluded, §6) |

### 1.4 Checked: access today

- Every business development table has **one read policy: `is_staff()`** (admin and staff). Finance and clients read
  none of them (finance reads accepted proposals only, Phase 6).
- `/admin/reports` is the finance reports page: `canAccessFinance` (admin, finance). **Staff are blocked from it**
  (`STAFF_BLOCKED_PREFIXES`). Business development reporting therefore needs its own page.
- `/admin` (the home page) is for admin and staff and shows *Attention*, *Recent work* and *Upcoming*.

## 2. Existing features to reuse

| Feature | Where | Use in Phase 7 |
|---|---|---|
| Per-currency totals and money formatting | `lib/pipeline/value.ts` (`currentValue`, `totalsByCurrency`, `formatMoney`), `lib/tenders/values.ts` | The same rules for the current value (confirmed, otherwise estimated) and the same formatting |
| Kampala dates | `lib/sales-leads/dates.ts` (`todayInKampala`) | Periods and "this month" are Kampala days, not UTC |
| Progress bar and page primitives | `components/ux/primitives` (`PageHeader`, `Section`, `EmptyState`), the `Bar` pattern on `/admin/reports` | Simple accessible bars and tables; no chart library |
| Attention counts | `proposal_attention_count`, `tender_attention_count`, and the follow-ups badge count (computed in the admin layout, decision A15) | Reused on the dashboard cards, not re-implemented |
| Role helpers and route guards | `lib/security/roles.ts` | `canUseBusinessDevelopment` for the reports page; admin-only sections with `isAdmin` |
| Audit | `write_audit_log` (definer-only) and the Phase 5/6 audited-download pattern | Every CSV export is audited (R10) |
| Guarded DEV runner pattern | `scripts/apply-migrations-067-070.mjs` | The runner for 071 |

## 3. Gaps

1. No business development figures anywhere for staff beyond per-list totals.
2. No conversion figures: lead → qualified → opportunity → won, by business, sector or source.
3. No view of win and loss reasons, time in stage, or stalled opportunities across the pipeline.
4. No forecast of when open value is expected to close.
5. No tender reporting beyond the list (Phase 5 §15 is unbuilt).
6. No proposal reporting beyond list totals (acceptance rate, time to approve and to accept).
7. No activity volume figures.
8. No way to compare won value with what was invoiced.
9. No exports of business development data.
10. **Row limits:** pages that read rows and add them up in the browser or server silently stop at the API's row
    limit (1,000 rows by default). Reports must aggregate in the database instead (R3).

## 4. Proposed Phase 7 scope

1. **A business development reports page**, `/admin/insights` ("Insights"), for admin and staff, under Business
   development. Sections (§8):
   - pipeline now (open, late-stage, by stage and business, per currency);
   - forecast by expected close month (unweighted);
   - conversion funnel by business, sector and source;
   - outcomes: won, lost and closed, with reasons;
   - time in stage and stalled opportunities;
   - tenders (the Phase 5 §15 list);
   - proposals (counts, acceptance rate, time to approve and accept);
   - activity volume.
2. **Filters:** period (month, quarter, year to date, last 12 months, custom), business, and (admin only) owner.
3. **Dashboard cards on `/admin`:** a small *Business development* row for admin and staff, linking into the reports.
4. **Admin-only won-versus-invoiced comparison** (Phase 3 §9), read-only, in the reports page.
5. **CSV exports** of each section through an authenticated, audited route, with protection against spreadsheet
   formula injection.
6. Migration **071** (report functions, export audit, supporting indexes), with a down file, PGlite tests, a
   guarded DEV runner, role-account checks and a browser walkthrough.

Exchange rates and any combined UGX/USD figure are **not** in scope (Q1: per-currency reporting only; migration 072
is excluded).

## 5. Explicit exclusions

- **No new business tables** and no denormalised or cached reporting tables (Phase 5 §15). Reports are computed when
  the page loads.
- **No weighted pipeline from invented percentages** (Phase 3 P8), and no administrator-entered stage
  probabilities. See §8.2.1 for the evidence-based alternative (R6, Q4).
- **No exchange rates and no combined UGX/USD figure** (Q1). Migration 072 is excluded.
- **No targets or quotas** (Q5).
- **No business development reporting for finance** (Q7).
- **No revenue claims.** Pipeline, forecast, won and bid values are labelled *estimates, not revenue*; revenue stays
  in the finance reports.
- No targets or quotas (Q5), no commission, no scoring of staff.
- No scheduled or emailed reports (they would need a cron job; excluded by architecture §D.3).
- No chart library; bars and tables only (smaller pages, accessible, printable).
- No change to any stage, transition, value or status rule of Phases 1–6.
- No change to `/admin/reports` (the finance page). Its existing CSV links are not protected against formula
  injection; this is **noted, not silently fixed** (§13, R11).
- AI summaries and suggestions (Phase 8). Production.

## 6. Recommended database design

### 6.1 Report functions (migration 071)

One SQL function per report section, all with the same shape:

- `LANGUAGE sql` or `plpgsql`, **`SECURITY INVOKER`**, `STABLE`, `SET search_path = public`. Because they run as the
  caller, **the existing read policies apply unchanged**; the functions add no access.
- Each starts with an `is_staff()` check and refuses others with 42501, so finance and clients get a clear refusal
  rather than empty figures.
- They return small aggregated result sets (rows of labels, counts and amounts per currency), never raw records with
  personal data.
- Parameters: `p_from date`, `p_to date` (Kampala days, inclusive), `p_business text NULL`, `p_owner uuid NULL`.
  `p_owner` is honoured only for administrators (R8); for staff it is ignored and noted in the result.
- EXECUTE granted to `authenticated` only; anon has none.

Proposed functions:

| Function | Returns |
|---|---|
| `report_pipeline_now(p_business)` | Open opportunities by stage × business × currency: count, current value, count without value; late-stage subtotal (`proposal_submitted` onwards) |
| `report_forecast(p_business, p_months)` | Open opportunities by expected close month × currency (unweighted), plus counts with no date and with a date already past |
| `report_stage_win_rates(p_business)` | Per business and stage: the evidence counts (won, lost, closed without decision), the Wilson 95% interval, and whether the stage meets the evidence threshold (§8.2.1). Never returns a rate for a stage below the threshold |
| `report_funnel(p_from, p_to, p_business, p_dimension)` | Leads created in the period, then how many were qualified, became opportunities and were won, grouped by `business`, `sector` or `source` (a fixed list of dimensions, never free SQL) |
| `report_outcomes(p_from, p_to, p_business)` | Won, lost and closed opportunities closed in the period by `outcome_reason` × currency; win rate by count = won ÷ (won + lost); closed-without-decision shown apart |
| `report_stage_times(p_from, p_to, p_business)` | From `opportunity_history`: median and average days spent in each stage, for opportunities closed in the period; open opportunities with no stage change for 30, 60, 90 days |
| `report_tenders(p_from, p_to, p_business)` | The Phase 5 §15 list (§8.6) |
| `report_proposals(p_from, p_to, p_business)` | Proposals by status and doc type; acceptance rate (accepted ÷ (accepted + declined)); median days submitted → approved and sent → responded; accepted value per currency |
| `report_activity(p_from, p_to, p_business, p_owner)` | Completed activities by kind × month (× owner for administrators); planned and overdue counts |
| `report_won_vs_invoiced(p_from, p_to, p_business)` | **Admin only** (refuses staff with 42501). Won opportunities closed in the period with their confirmed value, and the total of non-cancelled invoices on projects linked to them (Phase 6 link), per currency. Invoices in a different currency are listed apart, never added |
| `record_report_export(p_report text, p_filters jsonb)` | `SECURITY DEFINER`. Staff only. Validates `p_report` against a fixed list and writes one audit row (`report.exported`) with the filters. No personal data |

**Dates:** all period boundaries are Kampala days. "Closed in the period" uses `actual_close_on`; "created in the
period" uses `created_at` converted to Kampala time.

**Small numbers:** every rate is returned with its numerator and denominator; the page shows "n too small" below 5
(R7) instead of a misleading percentage.

### 6.2 Indexes (migration 071)

Only where a report would otherwise scan a growing table:

- `opportunities (actual_close_on) WHERE actual_close_on IS NOT NULL`
- `opportunity_history (event, created_at)`
- `activities (status, occurred_at)`

(`proposals` already has `proposals_status_idx` from 067; no proposal index is added.)

They change no data; the runner checks that every existing table is otherwise unchanged.

### 6.3 Exchange rates: excluded

The owner chose per-currency reporting only (Q1). No `exchange_rates` table, no rate entry screen and no combined
figure are built. Migration 072 is excluded. Phase 3 §7.3 remains the design reference if this is ever wanted later,
as a separately approved change.

## 7. Proposed migrations and rollback

| Migration | Contents | Down |
|---|---|---|
| `071_reports.sql` | Report functions (invoker), `record_report_export` (definer), indexes | Drops the functions and indexes. Safe at any time: they hold no data. Audit rows stay |

Migration 072 is excluded (Q1). 071 is applied on DEV only by a guarded runner with the same safeguards as 063–066 and 067–070 (DEV
reference pinned, file fingerprints, fresh snapshot, transaction, every existing table fingerprinted, rolled-back
probes as the DEV test accounts).

## 8. Report contents

All values per currency; *estimates, not revenue* on every pipeline, forecast, won and tender value.

### 8.1 Pipeline now
Open count and current value by stage and by business; late-stage subtotal; count of open opportunities without a
value. Each figure links to the pipeline list with the same filter.

### 8.2 Forecast
Open value by expected close month for the next 6 months (unweighted), plus *no close date* and *close date passed*
(these link to the list). **The unweighted forecast is always shown**, whatever the historical evidence.

Beside it, where the evidence allows (§8.2.1), a second, clearly labelled line: *"at past stage-to-win rates"*.

#### 8.2.1 Historical stage-to-win rates (R6, as refined at approval)

**What a stage's rate means.** For business *b* and stage *s*: of the opportunities in *b* that reached *s* and have
since been decided, the share that were won.

- **Reached *s*:** the opportunity's history shows it entered *s* (its creation for `opened`, otherwise a
  `stage_changed` event with `to_stage = s`). An opportunity counts at most once per stage, even if it entered the
  stage more than once.
- **Decided:** its current outcome is `won` or `lost`. Reopened opportunities count by their current outcome; one
  that is open again is not decided.
- **Look-back:** decided (`actual_close_on`) within the 24 months before the report date.
- **Numerator** = won. **Denominator** = won + lost.
- *Closed without decision* (withdrawn, created in error, duplicate, …) and still-open opportunities are **not** in
  the denominator. Their counts are shown next to the rate so the reader can see what was left out.
- Rates are per business and per stage. They are **never pooled** across businesses or borrowed from another stage.

**Evidence threshold, per stage.** A stage's rate is used only if both hold for that stage on its own:

1. **Denominator ≥ 20** decided opportunities; and
2. the **95% Wilson score interval** for the rate is **no wider than 30 percentage points** (±15).

Twenty closed opportunities in a business do **not** make every stage eligible: each stage is tested on its own
denominator, and later stages usually have fewer.

**Why this threshold.** The Wilson interval is the standard interval for a proportion from small counts; unlike the
simple ±1.96·√(p(1−p)/n) interval it does not collapse to zero width at 0% or 100%. Requiring a width of at most 30
points means a displayed rate is known to within about ±15 points. The denominator this needs depends on the rate
itself:

| Observed rate | Smallest denominator meeting a 30-point width |
|---|---|
| 0% or 100% | 9 (so the floor of 20 applies) |
| 10% or 90% | 18 (floor of 20 applies) |
| 20% or 80% | 26 |
| 30% or 70% | 33 |
| 50% | 39 |

Example: 10 won of 20 gives a 95% interval of 30%–70% (40 points wide), so it is **not** used; 20 won of 40 gives
35%–65% (30 points), so it is. The floor of 20 stops a run of all-wins or all-losses in a few cases from passing on
width alone.

**What is shown.**
- For every stage, eligible or not: the numerator and denominator (*"12 won of 31 decided"*), the closed-without-
  decision and still-open counts, and the 95% interval.
- An eligible stage shows its rate with those counts. An ineligible stage shows no rate, with the reason: *"Not
  enough history: 14 decided (20 needed)"* or *"Too uncertain: 95% range 28%–66% is wider than 30 points"*.
- **Weighted line:** for each open opportunity with a value in an eligible stage, value × that stage's rate, summed
  **per currency**. Open value in ineligible stages is **not** weighted and not estimated by any other rate; it is
  listed beside the line as *"not weighted (insufficient evidence): n opportunities, UGX x / USD y"*. The line states
  its coverage (*"covers 7 of 15 open opportunities"*). If no stage is eligible, there is no weighted line, only the
  explanation.
- The weighted line is labelled *"at past stage-to-win rates; an estimate, not revenue"*.
- No administrator-entered probabilities, no default percentages, no smoothing towards a prior.

**Known limits (stated on the page and in the record).** Rates describe the last 24 months and may not hold for the
future. Excluding still-open opportunities can bias rates when many old opportunities remain open; the still-open
count is shown for that reason.

### 8.3 Conversion
Funnel for leads created in the period: created → qualified → opportunity → won, by business, sector or source (one
at a time). Disqualification reasons for the same leads. Leads still open are shown as *still in progress*, not as
losses.

### 8.4 Outcomes
Won, lost and closed in the period with reasons, value per currency, and win rate by count. A list of the largest
won and lost opportunities (reference, organisation, value), linking to each.

### 8.5 Time and stalls
Median days in each stage (closed opportunities in the period); open opportunities stalled 30, 60 and 90 days in
their current stage; opportunities with no completed activity in 30 days.

### 8.6 Tenders (Phase 5 §15)
- Counts by status, type, sector (the issuer organisation's sector; tenders have no sector of their own), business,
  source and month identified.
- Bid rate (decided to bid ÷ decided); win rate by count (awarded ÷ (awarded + not awarded)).
- No-bid and not-awarded reasons; win factors.
- Days from identified to decision and from decision to submission; submissions within 24 hours of the deadline;
  lapsed deadlines.
- Library documents expiring within 30 and 60 days; supplier registrations by issuer and validity.
- Values: estimated, bid and awarded, each per its own currency.
- **Linked pairs (R5):** a tender with a `related_opportunity_id` is counted once in any combined pursuit count and is
  marked *also in the sales pipeline*; the tender and sales values are never added together.

### 8.7 Proposals
Counts by status and type; acceptance rate; median days to approval and to response; accepted value per currency;
expired without response.

### 8.8 Activity
Completed calls, meetings and emails by month and business; planned and overdue follow-ups; per owner for
administrators only (R8).

### 8.9 Won versus invoiced (admin only)
For each won opportunity closed in the period: confirmed value, linked project(s), invoiced total (non-cancelled
invoices on those projects) and the difference, per currency. Opportunities with no linked project are listed as
*not handed over*. It is labelled *comparison only; revenue is in Finance reports*.

### 8.10 Dashboard cards on `/admin` (admin and staff)
One row, each card linking to its report or list:
- open pipeline per currency (count and value), *estimates*;
- won this month per currency;
- my overdue and due-today follow-ups (the same count as the Follow-ups badge);
- tenders due within 7 days;
- proposals needing attention (Phase 6 count).

Staff see team figures for pipeline and won (as on the pipeline list today) and their own follow-ups (R9).

## 9. Permissions

| | Admin | Staff | Finance | Client / signed out |
|---|---|---|---|---|
| `/admin/insights` and its sections | yes | yes, except per-owner breakdowns (R8) and won-versus-invoiced | redirected (no business development access) | redirected |
| Dashboard business development cards | yes | yes | no | no |
| Filter by owner | yes | no (ignored by the functions) | — | — |
| Won versus invoiced | yes | no (refused 42501) | no | no |
| CSV exports | yes | yes, the sections they can see (Q6) | no | no |

The report functions add no access: they run as the caller, so the existing `is_staff()` policies decide what is
counted. Finance access to business development figures is not proposed (Q7).

## 10. Exports

- Route `GET /api/reports/insights/[section]?…filters`, server-side, the caller's session (no service key).
- Allowed only for the roles in §9; others get 404 (signed out: 401), as the proposal PDF route.
- Calls `record_report_export` **before** building the file; if the audit fails, no file is sent.
- `text/csv; charset=utf-8` with a byte-order mark (for Excel), `Content-Disposition: attachment`,
  `Cache-Control: private, no-store`; excluded from the service worker cache.
- **Formula injection:** any cell starting with `=`, `+`, `-`, `@`, tab or carriage return is prefixed with `'`.
  Unit-tested.
- Exports contain aggregates and, for list sections, reference, organisation name, business, stage, owner name,
  dates and values. **No contact emails or phone numbers.**
- Filenames carry the section and period, e.g. `insights-outcomes-2026-Q4.csv`.

## 11. Pages and navigation

- `/admin/insights`: one page with section anchors and a filter bar; each section is a server component calling one
  report function. A failed section shows its own error and does not break the page.
- Business development nav gains **Insights** (admin and staff), after Proposals.
- `/admin` gains the *Business development* card row (admin and staff).
- Finance's allow-list is unchanged, so finance is redirected away automatically.

## 12. Validation and testing

| Test | What it proves |
|---|---|
| PGlite DB tests for each function | Exact figures on a seeded data set with known answers: per-currency sums never mixed; current value rule; Kampala month boundaries (23:30 UTC on the last day counts in the next Kampala day); win rate numerators and denominators; linked tender pairs counted once; closed-without-decision kept apart; leads still open not counted as lost |
| Role tests | finance and client refused (42501) by every function; staff refused `report_won_vs_invoiced`; staff `p_owner` ignored; anon cannot execute |
| No-write test | Every report function leaves every table unchanged (fingerprint before and after) |
| Export tests | Formula-injection escaping; BOM; headers; audit before file; 404/401 for other roles; no contact details in any export |
| Unit tests | Period parsing and validation (no free SQL, fixed dimensions), small-number display, formatting, the July financial year (Q3) |
| Stage-rate tests | Wilson interval values against known results; the threshold at its edges (19 vs 20 decided; widths just over and under 30 points); a stage reached twice counted once; closed-without-decision and open excluded from the denominator; no pooling across businesses; ineligible stages left unweighted and reported with their reason; no weighted line when no stage is eligible; the unweighted forecast always present |
| Page tests | Column existence for every query; server/client boundary; nav and route guards; service worker bypass |
| Runner tests | Guards, fingerprints, rehearsal |
| DEV role-account checks | Real sign-ins: each role's access to each function and the export route |
| Browser walkthrough | All roles, on DEV with fictional labelled data (§16) |

**Not tested:** behaviour under concurrent load and with large data volumes. The functions are read-only, so there
is no race risk to data, but speed at production volumes is not proven (PGlite and the small DEV data set only).

## 13. Security and data-integrity risks

| Risk | Mitigation |
|---|---|
| A report reveals data a role cannot otherwise read | Invoker functions under existing RLS, plus an explicit `is_staff()` / admin check; role tests |
| Aggregates leak personal data | Functions return labels and numbers; exports exclude contact details |
| Mixed currencies added together | Every amount is grouped by currency in SQL; tests assert no mixed totals |
| Pipeline mistaken for revenue | Labels on every figure; won-versus-invoiced is admin-only and labelled a comparison |
| Silent truncation at the API row limit | Aggregation in the database; tests with more than 1,000 rows |
| CSV formula injection | Escaping in Phase 7 exports. **Pre-existing:** `/admin/reports` CSV links are not escaped (noted; R11) |
| Misleading rates from tiny samples | Numerator and denominator always shown; "n too small" below 5 |
| Double counting tender and opportunity | Linked pairs counted once in combined counts; values never summed across the two |
| Export abuse | Every export audited with its filters |
| Slow pages at larger volumes | Indexes in 071; each section loads independently; not load-tested (stated) |

## 14. Effect on earlier phases

| Phase | Change |
|---|---|
| 1–6 | No table, column, policy, status, stage or rule changes. Only new indexes (071) |
| Home page | A new *Business development* card row for admin and staff |
| Finance | None. `/admin/reports` unchanged; won-versus-invoiced reads invoices only for administrators, who can already read them |
| Navigation | One new link (Insights) |

## 15. Implementation sequence (after approval)

1. **Done at approval:** `portal/client-acquisition-phase-7` created from `c387ec7` (verified as the Phase 6 head),
   with this plan as its first commit. Steps 2–10 wait for implementation authorisation.
2. Migration 071 with its down file and PGlite tests (072 is excluded).
3. Period, filter and formatting logic in `lib/insights/*` with unit tests.
4. The Insights page and its sections; the dashboard cards; navigation.
5. The export route and its tests.
6. A guarded DEV runner for 071, with rehearsal tests.
7. A DEV seed script for **fictional, labelled** report data (DEV only, through the existing functions, never by
   direct inserts), because DEV has too little data to show the reports meaningfully. It is reviewed before it runs
   and records every record it creates.
8. Role-account checks, then the browser walkthrough with all roles, then fixes.
9. The full suite, `tsc`, build, final DEV verification of the earlier ranges, and a snapshot comparison.
10. `docs/CLIENT-ACQUISITION-PHASE-7.md`, then the report. Stop for review.

## 16. DEV-only rules (unchanged from Phases 5 and 6)

- DEV only (`outuocpsotiozkpyksex`); the reference is verified before every database operation.
- No production access; no push, merge or deploy; no production variables or secrets.
- No destructive database operations; no bypassing migration safeguards or approval checks.
- Stop on any unexpected data change, migration failure, permission issue or snapshot mismatch; no destructive
  repair.
- No privileged credentials in the browser; no weakening of policies.
- Never change an organisation's business relationship automatically; never create portal accounts automatically.
- Fictional, labelled test records only. Test passwords are never displayed.
- Concurrency and production-scale performance are not claimed as tested.

## 17. Decisions (approved 16 Dec 2026: all as recommended, R6 refined)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| R1 | Where reports live | A new `/admin/insights` page for admin and staff | Add sections to `/admin/reports` (finance page; staff are blocked from it) |
| R2 | Migration | 071 with report functions, export audit and indexes; no business tables | Compute in the page from raw rows (hits the row limit; personal data leaves the database) |
| R3 | How figures are computed | `SECURITY INVOKER` SQL functions under existing RLS, aggregated in the database | `SECURITY DEFINER` functions (would bypass RLS; more to get wrong) or views |
| R4 | Currency | Per currency always; never converted (Q1) | Convert everything to UGX |
| R5 | Tender linked to an opportunity | Counted once in combined counts, marked *also in the sales pipeline*; values never summed across tender and sales | Exclude linked tenders from tender reports |
| R6 | Weighting | No invented weights. Show *at past stage-to-win rates*, computed from decided history, **only for stages that meet the per-stage evidence threshold in §8.2.1** (refined at approval; the original wording was "when at least 20 closed opportunities exist in that business") | Admin-set percentage per stage (rejected, Q4) |
| R7 | Small numbers | Show numerator and denominator; "n too small" below 5 | Show percentages regardless |
| R8 | Per-person breakdowns | Administrators only; staff see team totals and their own figures | Everyone sees everyone (Q2) |
| R9 | Dashboard cards | One *Business development* row on `/admin` for admin and staff | A separate dashboard page only |
| R10 | Exports | Authenticated route, audited before the file, formula-injection escaping, no contact details | `data:` links in the page as `/admin/reports` does |
| R11 | `/admin/reports` CSV escaping | Note it; fix it only as a separate, approved change | Fix it silently in Phase 7 |
| R12 | Exchange rates | Build 072 only if the owner wants a combined figure (Q1). **Outcome: Q1 chose per currency only, so 072 is excluded** | Defer entirely |
| R13 | Won versus invoiced | Admin only, read-only, via the Phase 6 project link | Not in Phase 7 |
| R14 | Charts | CSS bars and tables; no chart library | Add a chart library |
| R15 | Periods | Kampala calendar months and quarters; year to date by the Uganda financial year starting 1 July (Q3) | Calendar year only |
| R16 | Scheduled reports | None (no cron) | A weekly email digest (needs a cron decision) |
| R17 | DEV data for the walkthrough | A reviewed seed script creating fictional, labelled records through existing functions | Walk through on the current tiny data set |
| R18 | Where this plan is committed | First commit of the Phase 7 branch, as in Phases 5 and 6 | Commit it now on the Phase 6 branch |

## 18. Owner's decisions (16 Dec 2026)

| # | Question | Decision |
|---|---|---|
| Q1 | Combined UGX/USD figure | **Per-currency reporting only. Migration 072 is not built.** |
| Q2 | Per-staff figures | **Administrators only.** |
| Q3 | Year to date | **Uganda financial year, starting in July.** |
| Q4 | Forecast weighting | **Historical stage-to-win rates where sufficient evidence exists** (§8.2.1); the unweighted forecast is always shown. |
| Q5 | Targets | **Excluded from Phase 7.** |
| Q6 | CSV exports | **Admin and staff, with every export audited.** |
| Q7 | Finance access | **No business development reporting access.** |
