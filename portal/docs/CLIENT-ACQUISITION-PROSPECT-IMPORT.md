# Client Acquisition: prospect import and outreach events (implementation record)

Plan: [CLIENT-ACQUISITION-PROSPECT-IMPORT-PLAN.md](CLIENT-ACQUISITION-PROSPECT-IMPORT-PLAN.md) (decisions §7, 16 Dec 2026).
Branch: `portal/prospect-import`. Status: **built and rehearsed on DEV, 16 Dec 2026. Not in production.**
Production needs the owner's go-ahead for each of: migration 073, the integration account and secret, and the import itself.

## What was built

### Migration 073 (`supabase/migrations/073_prospect_import.sql`, rollback in `down/`)

Additive only. No table created, no row changed.

| Change | Detail |
|---|---|
| Finance sector | `organizations.sector` may be `finance` (SACCOs, microfinance, banks). The check is replaced with the 052 list plus `finance`. |
| Outside references | `external_ref` on organisations, leads and activities, plus `activities.external_thread`. Format `source:id` (`sheet:SCH-HOT-002`, `gmail:<message id>`). Unique where set. A trigger stops it changing once set. Set through `set_external_ref` (staff). |
| Do not contact | On organisations and contacts: when, why and by whom. `set_do_not_contact`: staff can set it (reason of at least 5 characters); only an administrator can clear it (with a reason). Both are audited. |
| Lead priority | `sales_leads.priority` 1–5, set with `set_sales_lead_priority` (staff, audited). |
| `record_outreach_event(p)` | Records one sent email, bounce or reply through the existing functions (`save_sales_lead`, `save_activity`, `set_sales_lead_status`, `save_organization_contact`). It records each mail message once (an advisory lock plus a unique `gmail:<id>`). Details below. |

`record_outreach_event` in detail:
- **Which lead.** It tries these in order: the lead id given; the lead of the thread's earlier email; the prospect reference (`sheet:` on the lead, then on the organisation); then a single organisation whose public email, contact email or website domain matches the other side's address. If nothing matches, it writes nothing and returns `unmatched`.
- **Sent.** The first email to a prospect opens its lead: source `direct_outreach`, unverified (`ai_suggested`), owned by the organisation's owner (decision 2: the administrator), for the brand given. It then logs the email (completed, outbound, at the real send time) and plans one follow-up for 7 days later (never in the past). A newer email to the same lead replaces the older open follow-up.
- **Bounced.** Logs a note, cancels the follow-up, plans "Find a working email address" for the next working day, and moves the lead to Awaiting information.
- **Replied.** Logs an inbound email and adds the sender as a contact when a name is given (`provided_by_contact`). It cancels the follow-up and plans a high-priority "Answer …" task. With `opt_out: true` it marks the organisation and the contact do-not-contact, and the task becomes "Confirm removal and close the lead".
- **Never** creates an opportunity, a portal account or a merge, and never changes the organisation–business relationship.
- **Permissions.** Staff and administrators only (`org_assert_staff`). Finance, clients and signed-out callers are refused. The internal helpers cannot be called by anyone.

### Portal screens
- The organisation page shows "Do not contact" (mark, reason, who and when), the "Do not contact…" / "Allow contact…" dialogs, the "Imported from" reference, and labels for the new history entries. Contacts marked do-not-contact are labelled in the contacts list.
- The lead page shows a Priority selector (staff) and the "Imported from" reference.
- The sector list includes "SACCOs, banks and finance".

### Outreach-events endpoint: `POST /api/integrations/outreach-events`
- **Request.** One event, or `{ "events": [...] }` with up to 50 events. Fields are listed in `lib/outreach/events.ts`. Unknown fields are dropped, and every value is checked before it reaches the database.
- **Authentication.** `Authorization: Bearer <OUTREACH_EVENTS_SECRET>`. The secret must be at least 32 characters, and the comparison takes constant time. If anything is not configured, the endpoint fails closed (503).
- **Writes.** It signs in with the public anon key as a dedicated "Outreach integration" staff account (`OUTREACH_INTEGRATION_EMAIL` / `OUTREACH_INTEGRATION_PASSWORD`) and calls `record_outreach_event` for each event. RLS, the role checks and the audit log therefore all apply, and the audit log names that account. No service-role key is used.
- **Response.** One result per event: `created`, `duplicate`, `unmatched`, `rejected` or `failed`.
- This is the only way the Claude Duet reply-watch routines should write; they must not write to Supabase directly.

### Import: `scripts/import-prospects-2027.mjs`
- **Input.** The "All prospects" tab as CSV, plus an outreach CSV (`prospect_id, contacted_email, message_id, thread_id, sent_at, subject, bounce_message_id, bounced_at`). An optional `group_with` column in the prospects CSV puts a row under another row's organisation (decision 4).
- **Mapping.** `lib/outreach/prospects.ts`, as in plan §2:
  - sector and brand from the sheet's labels;
  - the first email and phone go into the public fields and the others into the description;
  - size, observations, research ratings, notes and sources go into the description;
  - fit and pitch go into potential needs;
  - every organisation is created as research / researching / prospect, owned by the administrator.
- **How it runs.**
  - Dry run by default.
  - It signs in as a real account and calls only `save_organization`, `set_external_ref`, `set_organization_business` and `record_outreach_event`.
  - It finds organisations by `sheet:` reference and emails by message id, so running it again creates nothing.
  - A possible duplicate is reported and skipped unless `--confirm-duplicates` is given.
  - It writes a report and a write-back CSV (`prospect_id → portal_org_id, portal_lead_reference, outreach_state`) to `phase2c-reports/` (git-ignored).
- **DEV.** `--target=dev`, which checks the project reference and uses the DEV administrator test account.
- **Production.** `--target=production --confirm-production=unnwuiruhgmorwhkiugu`, with `IMPORT_EMAIL` / `IMPORT_PASSWORD` set by the person running it.
- **Real data.** The real CSVs go in `prospect-import-data/` (git-ignored, because the repository is public).

## Checks

| Check | Result |
|---|---|
| `tests/prospect-import-db.test.mjs` (073 on PGlite: sector, references, do-not-contact, priority, sent / bounce / reply / opt-out / unmatched / refusals, grants, rollback refuses while in use and re-applies) | 13/13 |
| `tests/outreach-events.test.mjs` (bearer check, validation, batch, processing as the integration account against PGlite, route source checks) | 5/5 |
| `tests/prospect-import-plan.test.mjs` (CSV, cleaning, mapping, grouping, runner on PGlite: dry run writes nothing, apply, second run changes nothing) | 5/5 |
| `tests/prospect-import-runner.test.mjs` (DEV guard, fingerprint, additive-only, PGlite rehearsal of object checks and probes) | 4/4 |
| Earlier rollback chains now remove 073 first (activities, opportunities, organisations, sales leads); vocabulary test reads the sector list from 073 | updated, passing |
| DEV snapshot `dev-snapshot-2026-12-16T13-47-46-779Z`, then `apply-migration-073.mjs --apply` on `outuocpsotiozkpyksex` | PASS 59/59 (every table unchanged apart from the new empty columns; rolled-back role probes left nothing behind) |
| DEV import with the fictional CSVs (`tests/fixtures/*-fictional.csv`): dry run, apply, apply again | 4 organisations, 5 events, 3 leads; second run: 0 created, 4 existing, 5 duplicates |
| Browser (local production build against DEV, DEV administrator): organisation page for the grouped hotel, lead priority change, do-not-contact set and cleared | as expected; saved and audited |
| Endpoint on the local build without configuration | 503 "not configured"; GET 405 |
| Launcher (`scripts/phase2c-dev-server.mjs`) blanks the three outreach variables, so under the DEV launcher the endpoint fails closed; the route uses `canUseBusinessDevelopment` from `lib/security/roles.ts` | test files passing |
| `tsc`, `next build` | clean |
| Full suite (`npm test`) | 1112 tests: 1107 passed, 5 failed. Two failures were this work's (launcher list, role literal) and are fixed; their files now pass. Three remain, all from earlier phases (below). |

**Three failures that predate this work.**
- The failures are `063-066 runner` (two tests) and `vocabulary matches the CHECK constraints in migrations 063 and 064`.
- Cause: the `git checkout master` for today's Phase 7 push rewrote every tracked file with CRLF line endings (`core.autocrlf=true`). The 063–066 runner and that vocabulary test are still sensitive to line endings. The Phase 7 review fixed this only for 067–071, by its own instruction.
- With the CRs removed, `063_tenders.sql` matches its recorded fingerprint exactly (`de482a21…`). The content has not changed.
- Not fixed here: it is unrelated, and the instruction is not to fix unrelated issues silently.

**Not tested.**
- **The endpoint signed in on DEV over HTTP.** Auto mode blocked writing the DEV staff test password into a temporary `.env.production.local`. The same code path (`processEvents` → `record_outreach_event` as a staff account) is covered against PGlite, and the database function is covered by the DEV probes.
- **Concurrency.** PGlite is a single connection. Repeated events are guarded by an advisory lock and a unique index, but they were not run in parallel against DEV.

## For production (each step needs the owner's go-ahead)
1. **Migration 073.** Snapshot first, then apply 073 in the Supabase SQL editor, as for 051–071. Fingerprint: `scripts/migrations-073.sha256.json`.
2. **Integration account and secret.** Create a staff profile named "Outreach integration" (by hand: the portal never creates accounts by itself). Set `OUTREACH_EVENTS_SECRET`, `OUTREACH_INTEGRATION_EMAIL` and `OUTREACH_INTEGRATION_PASSWORD` in Vercel, and deploy.
3. **Outreach CSV.** Build it from the mailbox (45 sent, 2 bounced), then check the prospects not in the sheet (for example Krish Group) and the Speke Group email.
4. **Import.** Dry run first, then apply, then write the references back to the sheet and freeze it.
5. **Duet routines.** Point the reply-watch routines at the endpoint.
