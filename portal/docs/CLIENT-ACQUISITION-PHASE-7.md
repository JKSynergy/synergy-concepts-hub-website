# Client Acquisition: Phase 7, Business Development Reporting

**Status: accepted by the owner, 16 Dec 2026** (after the review follow-up below). Accepted on the branch only:
not pushed, merged or deployed, and migration 071 is not applied to production.

Branch `portal/client-acquisition-phase-7`, built on the approved plan commit `942d51e`
(`CLIENT-ACQUISITION-PHASE-7-PLAN.md`: R1–R18 approved with the R6 refinement; Q1–Q7 decided). The base is Phase 6's
`c387ec7`. DEV only (`outuocpsotiozkpyksex`). **Production was not accessed or modified. Nothing was pushed, merged
or deployed.** Migration 072 (exchange rates) is excluded: there is no currency conversion anywhere.

The implementation authorisation message arrived cut off in the middle of its section 5 (R6). Everything after that
point was taken from the approved plan (§8.2.1 and §15–§18), and nothing beyond the plan was added.

## What it does

- **`/admin/insights`**, a new page for administrators and staff. It has nine sections, each with a CSV export:
  1. **Pipeline now:** open opportunities by stage, late stage, without a value.
  2. **Forecast:** six months by expected close month, not weighted, plus "close date passed", "no close date" and
     "later". A line at past stage-to-win rates is shown only where the evidence allows (R6, below).
  3. **Conversion:** leads created in the period by business, sector or source.
     - It shows qualified, became an opportunity, won, still in progress and ended without a win.
     - A lead that is still being worked counts as "in progress", never as a loss.
  4. **Outcomes:** won, lost and closed without decision, kept apart.
     - The win rate is won ÷ (won + lost). Closed without decision is not in its denominator.
     - Reasons are shown per currency, with the largest wins and losses.
  5. **Time in stage and stalls:**
     - median and average days per stage, from opportunity history;
     - open opportunities with no stage change for 30, 60 or 90 days;
     - open opportunities with no completed activity in 30 days.
  6. **Tenders:**
     - status, type, sector, business, source and month identified;
     - bid rate and win rate, with no-bid, not-awarded and win-factor reasons;
     - time to decision and time to submission, late submissions and lapsed deadlines;
     - expiring library documents and supplier registrations;
     - estimated, bid and awarded values, each in its own currency;
     - open pursuits, where a tender linked to an open opportunity is counted once.
     - Tender values are never added to opportunity values.
  7. **Proposals:** acceptance rate, accepted value (from the accepted version), submitted-to-approved and
     sent-to-response times, and proposals that expired without a response.
  8. **Activity:** completed activities by kind and month, planned and overdue.
     - Per-person figures are shown to administrators only (Q2).
     - An owner filter from staff is ignored twice over: the app drops it before calling the database, and the
       database also ignores it for non-administrators and returns a note row (shown if it ever appears).
  9. **Won versus invoiced (administrators only, R13):**
     - each won opportunity's confirmed value;
     - invoiced: every **non-cancelled** invoice on the projects handed over from it (the approved definition),
       with the part still in draft shown beneath it;
     - the difference.
     - Different currencies are never compared or added.
- **Filters:**
  - Period: this month, this quarter, financial year to date from 1 July (Q3), last 12 months, or custom dates of
    at most 5 years. Periods are Kampala calendar days.
  - Business.
  - Conversion grouping.
  - Activity owner (administrators only).
  - Every query parameter is checked; an invalid custom period falls back to the financial year with a message.
- **Rates.** Every rate shows its numerator and denominator ("12 of 31 (39%)"). Below 5 it shows "n too small" and
  no percentage (R7).
- **Amounts** are always per currency ("UGX 18,000,000 · USD 4,500") and are labelled as estimates, not revenue.
  Revenue stays in the Finance reports.
- **Business development cards on `/admin`** (admin and staff), one row, each a link:
  - open pipeline per currency;
  - won this month per currency;
  - my follow-ups that are overdue or due today (the same query as the Follow-ups badge, A15);
  - open tenders with a deadline within 7 days;
  - proposals needing attention (the Phase 6 count).
- **Navigation:** an *Insights* link after *Proposals and quotations*, for admin and staff. Finance has no link and the
  existing route guard sends finance away (Q7). The finance Reports page (`/admin/reports`) is unchanged.

### R6: historical stage-to-win rates (as refined at approval)

- **The rate.** For each business and each open stage: won ÷ (won + lost), among opportunities that reached that
  stage and were decided in the last 24 months.
  - "Reached" means a `created`, `stage_changed` or `reopened` history entry into the stage, counted once per
    opportunity.
  - Closed-without-decision and still-open opportunities are shown but are not in the denominator.
  - Businesses are never pooled.
- **When a rate is used.** Only if the stage has at least 20 decided **and** the 95% Wilson interval is no wider than
  30 percentage points.
  - Examples: 20 of 40 is used (29.6 points wide); 19 of 38 is not (30.7 points); 19 won of 19 is not (fewer than 20).
  - Otherwise the stage is listed with its reason, for example "Not enough history: 1 decided (20 needed)" or "Too
    uncertain: 95% range 34%–65% is wider than 30 points". Opportunities at that stage are shown as "Not weighted
    (insufficient evidence)" and are never estimated with another rate.
- **What is always shown.**
  - The forecast without weighting.
  - The weighted line's coverage ("covers 1 of 3 open opportunities with a value").
  - The per-stage evidence table, which always shows won of decided, the 95% range, closed without decision and still
    open.
- **No probabilities are entered by hand.**

## Screens

| Screen | Who | What changed |
|---|---|---|
| `/admin/insights` | admin, staff | new page (above) |
| `/admin` | admin, staff | *Business development* card row |
| Sidebar, *Business development* | admin, staff | *Insights* link after *Proposals and quotations* |
| `GET /api/reports/insights/[section]` | admin, staff | CSV export (below) |

## Who can do what

| | Admin | Staff | Finance | Client | Signed out |
|---|---|---|---|---|---|
| `/admin/insights` | yes | yes | redirected to invoices | redirected to `/client` | sign-in |
| Report functions (071) | all | all except won versus invoiced (42501) | refused (42501) | refused (42501) | no EXECUTE |
| Per-person activity | yes | no (owner filter ignored) | — | — | — |
| CSV export | all sections | all except won versus invoiced (404) | 404 | 404 | 401 |
| Export audit (`record_report_export`) | yes | yes, except won versus invoiced | refused | refused | no EXECUTE |

## Migration 071 (DEV only)

`supabase/migrations/071_reports.sql` is one transaction, with a rollback file at `down/071_reports.down.sql`. It
creates **functions and indexes only**: no table, view or cached data, and it changes no row.

- **Ten report functions**, all `SECURITY INVOKER`, `STABLE`, with `search_path = public`:
  `report_pipeline_now`, `report_stage_win_rates`, `report_forecast`, `report_funnel`, `report_outcomes`,
  `report_stage_times`, `report_tenders`, `report_proposals`, `report_activity`, `report_won_vs_invoiced`.
  - Each one calls `report_check`, which requires `is_staff()`, checks the period (both dates, from ≤ to, at most 5
    years) and checks that the business exists.
  - `report_won_vs_invoiced` also requires `is_admin()`.
  - Because they run as the caller, the existing RLS policies decide what is counted, and invoices are visible only
    to roles that can already see them.
  - EXECUTE is revoked from PUBLIC and anon, and granted to authenticated.
  - They aggregate in PostgreSQL and return small result sets. There is no 1,000-row API limit to hit: the PGlite
    test aggregates 1,200 activities.
- **Four helpers** (invoker; authenticated only):
  - `report_today` (Kampala date);
  - `report_day_start` (the instant a Kampala day starts);
  - `report_wilson` (95% Wilson interval);
  - `report_check`.
- **`record_report_export(p_report, p_filters)`**, the only `SECURITY DEFINER` function. It writes one
  `report.exported` audit row and nothing else.
  - It accepts staff only, from a fixed list of 10 report names. `won_vs_invoiced` is for administrators only.
  - Filters must be a JSON object of at most 500 characters, with only `from`, `to`, `business`, `owner`,
    `dimension` and `months` as keys.
  - No personal information is stored beyond the filters.
- **Three indexes.** I checked first that no equivalent existed (`proposals_status_idx` already exists, so none was
  added for proposals):
  - `opportunities (actual_close_on) WHERE actual_close_on IS NOT NULL`
  - `opportunity_history (event, created_at)`
  - `activities (status, occurred_at)`

### Runner and DEV application, 16 Dec 2026

The runner is `scripts/apply-migration-071.mjs`, with the reviewed fingerprint in `scripts/migrations-071.sha256.json`.
It follows the Phase 6 runner's pattern:

- The DEV ref is pinned, the database URL must match it, and writes must be confirmed.
- A snapshot under 6 hours old is required, with its hashes and live row counts checked.
- The file must match its sha256 fingerprint.
- Preflight requires 067–070 and no stray report objects.
- 071 is applied in one transaction. Inside it, every table's columns, row count and content hash are compared, and
  **any** difference rolls it back.
- Rolled-back probes run as the DEV test accounts.

Steps on DEV:

1. **Read-only state check.** Ref `outuocpsotiozkpyksex`, Postgres 17.12, 070 present, 071 absent, no report
   functions or indexes.
2. **Recovery snapshot.** `phase2c-reports/dev-snapshot-2026-12-16T09-13-04-914Z` (90 tables, 6,208 rows;
   git-ignored).
3. **`--apply`: PASS 88/88.**
   - Every function has the expected security mode, volatility, search path and grants.
   - No report function is a definer, and the indexes are as reviewed.
   - There is no reporting table or view, and the migration recorded no export.
   - All 89 public tables were unchanged, and storage was unchanged.
   - Probes:
     - admin can run all 10 functions;
     - staff can run 9, and is refused the comparison;
     - finance, client and anon are refused all 10;
     - per-person activity is for admin only;
     - the export audit accepts a staff export (rolled back) and refuses an unknown report, an unknown filter key,
       staff for the comparison, finance, client and anon.
   - The probes left nothing behind (every table, the audit count and the account count).
   - Report: `phase2c-reports/migration-071-report.json`.
4. **`--verify-only` after the walkthrough: PASS 84/84.** It writes nothing and rolls back its probes. It reported 6
   `report.exported` rows since applying: the 3 staff and 3 admin exports from the walkthrough. Report:
   `phase2c-reports/migration-071-report.verify.json`.

### Fictional DEV data (R17)

`scripts/phase7-dev-seed.mjs` signs in as the DEV staff test account with the public key and creates data through
the portal's own RPCs only: no service key, no direct writes and no backdating. It refuses to run twice. It created:

- 3 organisations (`P7 … (DEV test)`): hotel, schools trust, clinic;
- 7 leads:
  - 1 still new;
  - 1 disqualified (no budget);
  - 5 qualified, each becoming an opportunity:
    - Proposal submitted, UGX 18,000,000;
    - Negotiation, USD 4,500;
    - won, UGX 6,500,000;
    - lost to a competitor, UGX 3,000,000;
    - closed without decision (withdrawn);
- 4 activities (3 completed, 1 planned);
- 1 tender with an issuer budget of UGX 2,500,000, deadline in 5 days.

The ids are in `phase2c-reports/phase7-dev-seed.json`. No sign-in account was created, and nothing was merged or
deleted. No organisation's business relationship was changed by hand: any change happens only through the RPCs'
existing rules. The same calls are rehearsed on PGlite first (`tests/reports-seed.test.mjs`).

### Real-account checks

`scripts/phase7-rls-accounts.mjs` signs in as each DEV test account through the public API: **PASS 82/82.**

- Admin runs all 10 functions.
- Staff runs 9, with no per-person rows, and is refused the comparison (42501).
- Finance, client and signed-out are refused all 10.
- Direct reads of the underlying tables are unchanged: staff read, the others get none.
- Every export-audit call that should be refused is refused.

Only refusals are tried here; successful exports were made through the real route in the walkthrough.

## Tests

| File | What |
|---|---|
| `tests/reports-db.test.mjs` (17) | security modes, grants and indexes; roles; input checks; export audit; one scenario per report with controlled fixtures and exact answers (Kampala day boundary at 21:30 UTC; ever-qualified; in progress is not a loss; linked tender counted once; per-stage evidence at the threshold edges, duplicate history counted once, 24-month look-back, no pooling; weighted forecast only where eligible; 1,200 activities aggregated; archived activity left out; won versus invoiced with issued, draft, cancelled and other-currency invoices, and the non-cancelled total; the archive rule); no report writes anything; rollback and re-apply |
| `tests/reports-runner.test.mjs` (4) | DEV guard, fingerprint, single transaction with nothing destructive and no conversion, "no table may change", full PGlite rehearsal of the object checks and probes (≥ 75 checks), and that a wrongly granted function is caught |
| `tests/reports-seed.test.mjs` (1) | the DEV seed's exact RPC calls as staff on PGlite, labels, and where the data shows in each report |
| `tests/insights-unit.test.ts` (11) | financial year and periods, filter parsing from untrusted input, rate display, per-currency sums, CSV formula-injection protection, quoting and BOM, the section list equals 071's allow-list, argument and audit keys, the won-versus-invoiced export total |
| `tests/insights-pages.test.mjs` (5) | every function the page, cards and route call exists with those argument names; server components only and no service key; export route order (401, 404s, audit before data, no file if the audit fails, headers); admin-only parts hidden from staff; finance Reports page untouched |
| `tests/workspace-nav.test.ts`, `tests/pwa-portal.test.mjs` | Insights link order and roles; the export route and `/admin/insights` are never cached by the service worker |

Earlier phases' rollback-chain tests now remove 071 first (six files). Phase 4's function-privilege test now leaves
`report_activity` to the Phase 7 tests: it is a read-only invoker function that its `%activit%` name filter matched.

Final full suite and build results are in §Commits.

## Browser walkthrough (DEV, production build on port 3100, all roles)

- **Staff:**
  - The `/admin` cards matched the data:
    - 3 open opportunities, UGX 18,000,000 · USD 4,500 (one older opportunity without a value);
    - 2 won this month, UGX 6,500,000 · USD 1,200;
    - follow-ups 0, the same as the badge;
    - 1 tender due;
    - 0 proposals needing attention.
  - The *Insights* link sits after *Proposals and quotations*. All eight staff sections rendered, with no
    won-versus-invoiced section and no owner filter.
  - The forecast showed "No weighted figure", listed the two opportunities as "Not weighted (insufficient evidence)",
    and showed the evidence table with reasons.
  - Exports:
    - `outcomes` and `activity` returned `text/csv` with a BOM, as `attachment` with `private, no-store`;
    - `won_vs_invoiced` returned 404, as did an unknown section;
    - a bad custom date returned 400;
    - an owner filter passed by staff was ignored.
  - DEV then held exactly three `report.exported` audit rows, all staff, one per successful export.
- **Signed out:** the export route returned 401.
- **Admin:**
  - The owner filter appeared, listing the active team.
  - Per-person activity was shown.
  - *Won versus invoiced* listed OPP-2026-0007 (UGX) and OPP-2026-0002 (USD), both "Not handed over". That is
    correct: Phase 6's handover project belongs to OPP-2026-0003, which is still open.
  - Exports of the comparison, the owner-filtered activity and the per-stage evidence all worked.
  - The admin's follow-ups card showed 1, the same as the badge.
- **Finance:** `/admin/insights` sent them to `/admin/invoices`, there was no Insights link, every export returned 404,
  and `/admin/reports` still loaded.
- **Client:** `/admin/insights` sent them to `/client`, and every export returned 404.
- **Phone width (375 px):** nothing wider than the screen; the six wide tables scroll inside their frames.
- **Fixed during the walkthrough:**
  - outcome reasons were split by currency onto separate lines; they are now one line each, with every currency
    listed and "without a value" counted;
  - tender types, statuses and sources now use their proper labels;
  - CSV outcome rows now read "Outcome, Closed without decision, …".

## Deviations from the plan (documented, not silent)

1. **`report_stage_win_rates`** returns a typed row per business and stage rather than the generic row shape, so the
   evidence table can show every count (plan §6.1 lists the function; the shape is an implementation choice).

## Owner review follow-up (16 Dec 2026)

The owner's review raised six items. Each is resolved as follows.

### 1. Won versus invoiced: reconciled to "non-cancelled"

The first build counted issued invoices only. It now follows the approved definition (plan §6.1): **invoiced is the
total of every invoice that is not cancelled**, issued and draft together, per currency.

- Migration 071 is unchanged: `report_won_vs_invoiced` already returned the non-cancelled invoices in two parts
  (`invoiced` = issued, `draft_invoices` = draft) and never cancelled ones.
- The page shows "Invoiced (not cancelled)" as one figure, with "of which … still in draft" beneath it; the difference
  is the won value less that figure. Other currencies are listed apart and never compared.
- The CSV adds an "Invoiced, not cancelled (issued + draft)" row per opportunity and currency, followed by its two
  labelled parts, each carrying the opportunity reference (`withInvoicedTotals` in `lib/insights/sections.ts`).
- Tests: the database test checks sent + paid + draft = the total and that the cancelled invoice is not counted; a unit
  test checks the export rows.

### 2. Archived records: one rule, applied everywhere, and tested

**A record is left out only by its own archive flag, never by its parent's.**

| Record | Own archive flag | In the reports |
|---|---|---|
| Leads | yes (`archive_sales_lead`, admin) | left out when archived (funnel) |
| Activities | yes | left out (activity, no-recent-activity count) |
| Tenders | yes | left out (tenders) |
| Proposals | yes | left out (proposals) |
| Company library documents | yes (and superseded) | left out (expiring documents count) |
| Opportunities | **none** (they are closed, never archived) | always counted, including when their lead or organisation is archived |
| Organisations | yes | not filtered: an archived (or merged) organisation's opportunities, tenders and proposals still count; its name is still shown |
| Projects and invoices | none | always counted (cancelled invoices excluded) |

This matches each list page's default. Archiving is a tidy-up for mistakes and duplicates; it does not rewrite history,
so an archived lead's won opportunity stays won. A new database test sets up an archived lead with a won opportunity,
an archived organisation with an open opportunity, an archived tender and an archived proposal, and checks each rule.
The Insights page says so under the period line.

### 3. Migration indexes: measured, with a production sizing check

071 creates three indexes inside its transaction, not `CONCURRENTLY`. While each builds, its table can still be read
(the reports keep working) but `INSERT`, `UPDATE` and `DELETE` wait; the locks are held until 071 commits.

- Measured locally (`scripts/phase7-index-timing.mjs`, PGlite, in memory; usually slower than a managed server):

  | Rows per table | opportunities | opportunity_history | activities |
  |---|---|---|---|
  | 10,000 | 5 ms | 19 ms | 18 ms |
  | 100,000 | 39 ms | 209 ms | 193 ms |
  | 500,000 | 201 ms | 1,286 ms | 1,131 ms |

- DEV today: 9 opportunities, 58 history rows, 9 activities.
- Production was not inspected (never connected). Before approving 071 for production, the owner can run the read-only
  `scripts/phase7-production-sizing.sql` in the production SQL editor. Below about 500,000 rows per table, writes would
  pause for a second or two at most; far above that, build the indexes `CONCURRENTLY` in a separate step instead.
- The concurrency check (item 5, part C) confirmed the behaviour on DEV with real connections.

### 4. Migration fingerprints: line-ending independent for 067–071

Git stores the migrations with LF line endings; `core.autocrlf=true` writes CRLF on a Windows checkout (34 migration
files are CRLF in this working copy today). The Phase 6 runner hashed raw bytes, so a fresh Windows checkout of
067–070 would have been refused.

- New `scripts/migration-fingerprint.mjs` turns CRLF into LF before hashing; any other change (a lone CR, a changed
  character) still fails.
- Both `apply-migrations-067-070.mjs` and `apply-migration-071.mjs` use it, and the 067–070 runner now re-checks the
  fingerprint of the exact text it applies, as 071 already did.
- **No migration file and no recorded fingerprint changed**: they were taken from LF files, where the normalisation
  changes nothing. Tests check each file's fingerprint as stored, as a CRLF checkout, and that an edit is caught.
- Earlier runners (057–066) keep their own hashing; they were not part of this item.

### 5. Concurrency: verified on DEV with real simultaneous connections

`scripts/phase7-concurrency.mjs` (report `phase2c-reports/phase7-concurrency.json`): **PASS 13/13**, 12 separate
database sessions, every transaction rolled back, and every public table (89) identical before and after.

- **A. Simultaneous exports:** 12 sessions (staff and admin) recorded an export at the same moment. All succeeded in
  1.6 s in all, none waited on another, and each saw only its own uncommitted audit row.
- **B. Reports during a change:** while one session held an uncommitted change to an opportunity's value, 8 sessions
  ran the pipeline, forecast and activity reports at once. None was blocked (slowest 0.65 s), all saw only committed
  totals (no dirty reads), and the totals were unchanged after the rollback.
- **C. Index build:** while one session built an index on `activities`, a write to that table waited (lock timeout,
  55P03), a report reading it still ran, and the write went through once the build ended.

Not covered: concurrent HTTP requests through the Next.js export route (the database layer, where the audit row and
locks live, is what was tested), and load at production volumes.

### 6. Finance Reports CSV: accepted exception, documented separately

See `docs/KNOWN-ISSUE-FINANCE-REPORTS-CSV.md`. Phase 7 does not change the finance Reports page.

## Known limitations and notes

- **Per-person activity names** use the profile name, falling back to the email (the same as the owner pickers). On
  DEV the test accounts have no names, so their emails show. This is visible to administrators only, and only for
  Synergy staff, never clients' contacts.
- **Durations on DEV are 0 days**, because the seed cannot backdate. The PGlite tests check real durations with
  controlled dates.
- **No DEV stage has enough history for a weighted figure**, as expected with fictional data. The eligible path is
  covered by the PGlite tests.
- **`merge_organizations` limitation:** the previously documented limitation is unchanged; it is not touched by
  Phase 7.
- **No antivirus scanning** is involved in Phase 7.

## Deferred (not built, as approved)

- Exchange rates and any combined UGX/USD figure (migration 072, Q1).
- Targets and quotas (Q5).
- Any reporting for finance (Q7).
- Scheduled or emailed reports.

## Commits

- `942d51e` docs(client-acquisition): approve Phase 7 reporting plan
- `0e77524` feat(portal): Phase 7 business development reporting
- `fc46f40` docs(portal): Phase 7 implementation record
- `dbb647f` fix(portal): Phase 7 owner review follow-up
- this commit: records the owner's acceptance

Nothing was pushed, merged or deployed.
