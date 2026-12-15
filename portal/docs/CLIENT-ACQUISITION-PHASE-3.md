# Client Acquisition: Phase 3, Sales Pipeline

**Status:** final DEV verification complete (36/36). Implemented on branch `portal/client-acquisition-phase-1` and applied to the DEV project
`outuocpsotiozkpyksex` only, on 15 Dec 2026. Not pushed, merged or deployed. Production untouched. Awaiting review.

Built to the approved decisions P1–P14 in `CLIENT-ACQUISITION-PHASE-3-PLAN.md`. The weighted pipeline (P8) was
deferred as approved and is not implemented.

## What it does

A qualified sales lead becomes one **opportunity per Synergy business** pursuing it. Each opportunity has its own
owner, stage, value and dates, and moves through 12 fixed stages to Won, Lost or Closed without decision. Winning
records an agreed value only. It creates no invoice, project, agreement, booking, profile or client account. An
optional prompt afterwards can record the organisation as an active client of that business, but only if a person
presses it.

## Who can do what

| Action | Admin | Staff | Finance | Client |
|---|---|---|---|---|
| See the pipeline, board, opportunities | yes | yes | no (redirected, RLS returns nothing) | no |
| Create opportunities from a qualified lead | yes | yes | no | no |
| Edit details, value, dates, notes, collaborators | yes | yes | no | no |
| Move between permitted stages; Win, Lose, Close | yes | yes | no | no |
| Claim an opportunity with no owner | yes | yes | no | no |
| Reassign an owned opportunity | yes | **no** (42501) | no | no |
| Reopen Won, Lost or Closed (reason of 10+ characters) | yes | **no** (42501) | no | no |
| Change permitted moves (`/admin/pipeline/stages`) | yes | **no** (route and RPC) | no | no |

Collaborators get no extra permissions. Every rule is enforced in the database (SECURITY DEFINER RPCs with role checks,
RLS `is_staff()` reads, no table writes for `authenticated`). The routes and screens only mirror it.

## Screens

| Route | Purpose |
|---|---|
| `/admin/pipeline` | List with Open/Won/Lost/Closed/All tabs; search; filters for business, stage, owner (mine, involving me, unassigned), currency, closing period, overdue next action; totals per currency (UGX and USD never converted, never weighted) |
| `/admin/pipeline/board` | Nine open stages as columns with count and per-currency estimate; each card has a **Move** button (same dialog and action as the opportunity page; no drag and drop); terminal outcomes as links; one column at a time on phones |
| `/admin/pipeline/[id]` | Stage, next action, what is still needed for the next stage, organisation and contact, the source lead (live), needs, value with revisions, dates, owner and collaborators, outcome, notes, append-only history; admin Reopen; post-win prompt |
| `/admin/pipeline/stages` | Admin only: the fixed rules and stage requirements, listed apart from the adjustable switches |
| Lead page `/admin/qualification/[id]` | **Create opportunities**: eligibility, choose businesses, prefilled editable details, confirm, links to the results; an already-converted business is shown and cannot be chosen again. Opportunities section |
| Organisation page | Opportunities section |
| Navigation | Business development → Sales pipeline (admin and staff) |

## Stages and moves

Opened → Discovery → Needs confirmed → Solution development → Proposal preparation → Proposal submitted → Follow-up →
Negotiation → Decision pending → **Won / Lost / Closed without decision**.

*Fixed (cannot be changed):* the 12 stages; nothing moves into Opened; Lost and Closed are always possible from an open
stage with a reason; terminal stages are final except for admin reopening; moving backwards always needs a note.
*Adjustable (admin screen):* 72 of the 91 moves can be switched on or off and can require a note. By default Won is
permitted only from Proposal submitted onwards, and Opened → Won is a fixed "no". Every change is audited
(`opportunity.transition_changed`).

*Entry criteria (database constraints and RPC checks):*

| From | Needs |
|---|---|
| Discovery onwards | owner, next action and its date |
| Needs confirmed onwards | a description of the need (20+ characters) |
| Proposal submitted onwards | an estimated or agreed value; an expected close date |
| Won | agreed value and currency; a reason; the close date |
| Lost, Closed | a reason; the close date |
| Reason "other" | a note (5+ characters) |
| Close date | not in the future and not before the opportunity was opened |
| Reopen | admin; reason of 10+ characters; the target stage's criteria |

## Lead conversion safeguards (P9, P10)

- Only qualified, non-archived leads with an organisation and at least one business can be converted (checked in the
  preview and again in the RPC, with the lead row locked).
- One opportunity per lead and business: unique key plus an explicit check that refuses the whole request
  (`opportunity_exists`) if any chosen business already has one. A repeat or concurrent submission creates nothing and
  the dialog reloads the preview.
- A lead with opportunities must stay qualified and keep its organisation (trigger, migration 059).
- A business with an opportunity cannot be removed from the lead (deferred foreign key, migration 059).
- Budgets are never divided. Values start as "not yet known" unless the person enters an estimate. A value is
  prefilled only for a single-business lead with one unambiguous budget figure.
- Nothing else is created: no sign-in account, profile, invoice, project, agreement, booking or quotation.

## Migrations (DEV only)

| File | Contents | Rollback |
|---|---|---|
| `057_opportunities.sql` | `opportunity_stages` (fixed, trigger-protected), `opportunity_stage_transitions` (91 rows, guard trigger), `opportunities` (constraints above, immutable links, `OPP-YYYY-NNNN`), `opportunity_collaborators`, `opportunity_history` (append-only), RLS and grants | `down/057_opportunities.down.sql` |
| `058_opportunity_functions.sql` | 10 callable RPCs (preview, create, save, value, stage gaps, stage, reopen, owner, collaborators, transition); 6 internal helpers not callable by users; all audited | `down/058_opportunity_functions.down.sql` |
| `059_lead_conversion_safeguards.sql` | Converted-lead trigger; deferred lead/business foreign key | `down/059_lead_conversion_safeguards.down.sql` |

No existing table was altered except `sales_leads` (new trigger, 059) and `opportunities` referencing
`sales_lead_businesses`. Finance, projects, agreements, bookings, quotations, profiles and website enquiries are
untouched.

### DEV application, 15 Dec 2026

- Recovery snapshot `phase2c-reports/dev-snapshot-2026-12-15T17-06-37-227Z` (68 tables, 5,824 rows, sha256 manifest).
  It matched the 16:35 snapshot exactly. Against the pre-Phase 2 baseline (13:43), the differences were the Phase 2
  tables and the fictional Phase 2 walkthrough records, both reported in Phase 2.
- Runner `scripts/apply-migrations-057-059.mjs`, one migration per transaction with `--one`:
  - **057** (sha256 `a3181e8e…`): 12/12 checks; 67 existing tables unchanged (columns, rows, content hash).
  - **058** (`97893fee…`): migration checks passed and existing tables were unchanged. The report
    (`migration-057-059-report.058.json`) records **FAIL 24/26**: two probes were wrong, not the database. One counted
    invoices as the staff user, whom RLS hides them from. The other reopened an opportunity with no owner, which the
    entry criteria rightly refuse. The probes were corrected, a third probe was added, and a read-only re-run passed
    33/33 before 059 was applied.
  - **059** (`d9a019a7…`): 26/26 checks.
  - Verify-only after all three: 36/36.
- Post-rollout snapshot `dev-snapshot-2026-12-15T17-11-46-834Z`: 73 tables, 5,927 rows. The only differences are the
  five new tables (12 stages and 91 moves). Every existing table has the same row count and content hash.
- After the browser walkthrough, verify-only gave 26/27. The failing check was a fixture gap: the conversion probes
  need a qualified, non-archived lead with a business and no opportunities, and the walkthrough had converted both DEV
  leads. Without that lead the ten conversion probes do not run and are reported as one failed check (26 + 1).

### Final DEV verification, 15 Dec 2026 (after review)

- Snapshot before the fixture: `dev-snapshot-2026-12-15T18-04-00-864Z` (73 tables, 5,976 rows).
- Fixture created by `scripts/phase3-dev-fixture.mjs`. It signs in as the DEV admin test account and uses only the
  app's own audited functions. It needs `PHASE2C_CONFIRM_DEV_WRITES`, refuses to run twice, and never edits or deletes
  existing records. Fictional, clearly labelled records:
  - organisation **Phase 3 Verification Fixture Ltd (DEV test)**, `23bb8f23-3e05-4274-a3c9-c3be34cab00b`
  - lead **LD-2026-0003** "Phase 3 verification fixture lead (DEV test, do not convert)",
    `148155b9-840d-431a-90d0-d79b0c56e474`: qualified, Capture Films, no opportunities
  - audited as `organization.created`, `sales_lead.created`, `sales_lead.fit_updated`, `sales_lead.status_changed`
    (admin). Details in `phase2c-reports/phase3-dev-fixture.json`.
- `apply-migrations-057-059.mjs --verify-only`: **PASS 36/36**, "057=yes 058=yes 059=yes". With the fixture, all ten
  conversion probes run and pass, each rolled back. "Probes left nothing behind" passes, and LD-2026-0003 still has no
  opportunities. Log: `phase2c-reports/phase3-final-verify.log`.
- Snapshot after: `dev-snapshot-2026-12-15T18-12-14-555Z` (73 tables, 5,985 rows, project `outuocpsotiozkpyksex`).
  - **The fixture step** changed only `organizations`, `sales_leads`, `sales_lead_businesses`, `sales_lead_history`,
    `audit_logs` and `document_counters`.
  - **All of Phase 3** (17:06 snapshot before the rollout to 18:12) changed only:
    - the five new pipeline tables;
    - the fictional lead and organisation records from the walkthrough and the fixture;
    - `organization_businesses` (+1, the manual post-win prompt);
    - audit entries and counters;
    - the schema catalog.
  - **Unchanged** (row count and sha256): `invoices` 284, `payments` 133, `receipts` 133, `projects` 48,
    `service_agreements` 17, `bookings` 48, `quote_requests` 0, `profiles` 6, website enquiries (`leads`) 24.
  - **Auth:** 6 users, none created; passwords and roles unchanged. Only `last_sign_in_at` and `updated_at` moved,
    from this session's test sign-ins.
- Real-account access re-check (`phase3-rls-accounts.mjs`): PASS 34/34. Finance and client read 0 rows from all five
  pipeline tables and are refused every pipeline RPC (42501).

## Tests

| Suite | Result |
|---|---|
| `tests/opportunities-db.test.mjs` (PGlite, real migrations) | 26 tests: schema, fixed stages, roles, no direct writes, preview, conversion and refusals, repeat conversion, nothing created elsewhere, entry criteria, the full 91-move matrix, outcomes, reopen, admin switches, ownership, collaborators, values, append-only history, immutable links, 059 safeguards, manual post-win relationship, rollback |
| `tests/opportunities-unit.test.ts` | 7: vocabulary matches the SQL seed, reasons, values and totals, validation, filters |
| `tests/opportunities-actions.test.mjs` | 5: server actions against the real functions, role refusals, messages |
| `tests/phase2c-guard.test.mjs` | +1: the 057–059 runner refuses another project, a missing confirmation, and a missing, stale, foreign or altered snapshot |
| `tests/workspace-nav.test.ts` | nav item; admin, staff, finance and client route decisions for every pipeline route |
| Phase 1 and 2 down-migration tests | now unwind 059–057 first |
| **Full suite** (`npm test`, final run with `.next` removed first) | **920 tests, 919 pass, 0 fail, 0 cancelled, 1 skipped.** The skipped test is `pdf route output trace includes pdfkit standard fonts` (`tests/pdfkit-fonts-nft.test.mjs`), which skips when there is no build output |
| `next build` (final) | succeeds; no service key or database host in `.next/static` |
| PDF trace test after the build | **1/1 pass, 0 skipped** |
| `npx tsc --noEmit` (final) | clean, no output |
| `npm run lint` | **not run** (see Known limitations) |
| `scripts/phase3-rls-accounts.mjs` | PASS 34/34. Signed in as the real DEV accounts: finance and client read 0 rows from all five tables and every RPC returns 42501. No role can UPDATE a table directly |

Logs: `phase2c-reports/phase3-final-test-run.log`, `phase3-final-build.log`, `phase3-final-pdf-trace.log`,
`phase3-final-tsc.log`, `phase3-final-verify.log`, `phase3-lint.log`, plus the earlier `phase3-full-test-run.log`,
`phase3-rls-accounts.json`, `migration-057-059-report.*.json`.

## Browser walkthrough

See `phase2c-reports/PHASE-3-WALKTHROUGH.md` and the 32 screenshots in `phase2c-reports/phase3-screens/`.

## Known limitations and notes

- **Concurrency (not fully tested).** PGlite has a single connection, so the "concurrent" conversion test runs the
  two conversions one after the other. It proves that a second conversion is refused (`opportunity_exists`) and that
  the unique key holds. It does **not** prove behaviour under truly simultaneous requests. The row lock
  (`sales_lead_lock`, `SELECT … FOR UPDATE`) was checked only by reading the code, and the DEV probe also converts
  twice within one transaction.
  *Recommendation for a later phase:* a test against a real PostgreSQL (a disposable local container or a DEV branch
  database) with two connections:
  1. Connection A begins a transaction and calls `create_opportunities_from_lead` for a lead and business.
  2. Connection B makes the same call, with a statement timeout, and is shown to block on the lead row lock.
  3. A commits.
  4. B must then fail with `opportunity_exists` and must not create a second row.

  Repeat in reverse order, and add a variant with different businesses on the same lead, which should both succeed.
  Run it in CI against the container. It must never run against production.
- **Slow DEV round trips:** with the dev server against the remote DEV database, actions took 1–26 seconds and page
  refreshes up to about 20 seconds. Twice a network failure (`fetch failed`, `ENOTFOUND`) dropped a request or the
  session. Each failed conversion created nothing, and a retry worked. This is the environment, not Phase 3, but
  production response times have not been measured.
- **Dates:** "today" for close-date checks uses the database date; the UI uses Kampala time.
- **Lint (pre-existing technical debt).** The repository has no ESLint configuration file, also true on `master`,
  although `package.json` has `"lint": "next lint"` and lists `eslint` and `eslint-config-next`. As a result
  `npm run lint` opens Next.js's interactive setup prompt instead of linting, so no lint result exists for this or
  earlier phases. As instructed, no ESLint configuration and no lint-only changes were added on this branch. Adding a
  configuration and fixing what it reports should be its own change.
- **Deferred as approved:** weighted pipeline (P8), drag and drop (P11), automatic relationship updates (P12),
  proposals, projects or agreements from a won opportunity, tenders, follow-up sequences (later phases).
- **DEV test data left in place (fictional):** OPP-2026-0001 (closed, withdrawn), OPP-2026-0002 (won, USD 1,200),
  OPP-2026-0003 (open, from LD-2026-0002, which was qualified during the walkthrough); Rollout Test Lodge (DEV test) is
  recorded as an active client of Creative Hub; the verification fixture (Phase 3 Verification Fixture Ltd (DEV test)
  and LD-2026-0003). **Leave LD-2026-0003 unconverted**: the verify-only probes need it.
