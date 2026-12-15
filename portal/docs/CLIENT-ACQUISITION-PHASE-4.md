# Client Acquisition: Phase 4, Activities and Follow-ups

Branch `portal/client-acquisition-phase-4` (from `a77ad37`, the approved plan in
`CLIENT-ACQUISITION-PHASE-4-PLAN.md`, decisions A1–A18). DEV only. **Production was not accessed or modified.
Nothing was pushed, merged or deployed.**

## What it does

- **One activity record (A1).** A call, meeting, email, note, task or other is either *logged* (it already happened:
  completed) or *planned* (a follow-up someone will do). A follow-up is a planned activity. Notes can only be logged.
- **Links (A2, A3).** Every activity belongs to one organisation and can be linked to up to 20 contacts, leads and
  opportunities of that organisation. The organisation may be empty only when a linked lead has none. The business is
  taken from a linked opportunity when not chosen.
- **Lifecycle.** Planned → completed (with outcome) or cancelled (with reason). Completing can plan the next
  follow-up in the same step, keeping the organisation and links ("follow-up chain"). Completed or cancelled
  activities become planned again only through **reopen with a reason** (A7). Nothing is ever deleted; an
  administrator **archives** a mistaken record with a reason (A4). Archived records are kept, hidden from lists and
  timelines, and cannot be changed.
- **Outcome and direction (A16, A17).** Outcome is required when completing a call or meeting. Calls and emails may
  record inbound or outbound.
- **Next action stays (A8).** Lead and opportunity next-action fields are unchanged and are only updated when the
  user explicitly chooses "Also make this the next action" for a linked record. Nothing else on the record changes.
- **Independence from the pipeline (A9, A13).** Completing an activity never changes an opportunity's stage, value
  or outcome. Closing an opportunity never cancels its follow-ups; they stay open and are flagged ("N follow-ups are
  still planned although this opportunity is closed", and "Still open after closing" in the list). Opportunity
  history is unchanged and separate from activity history.
- **History and audit (A5).** Append-only `activity_history` (created, linked/unlinked, edited, assigned,
  rescheduled, completed, cancelled, reopened, archived) plus `audit_logs` entries for every change.
- **In-app notices (A11).** A recipient-specific notice when someone else gives you a follow-up, reschedules one of
  yours, or completes, cancels or reopens one you own or created. Never to the person who acted; de-duplicated by key.
  Each user chooses which events notify them. No email of any kind (A10: digest deferred).
- **Due and overdue in Kampala time.** Due today, overdue and upcoming are computed on page load in Africa/Kampala
  (UTC+3). A follow-up without a time is due by the end of its day.

## Screens

| Screen | Contents |
|---|---|
| `/admin/activities` "Follow-ups" (A15) | Views: My follow-ups (overdue, due today, upcoming), My activities, Team follow-ups (owner, business, kind and due filters), Completed and cancelled, Notices (with notification preferences). Search and filters by GET parameters. Log activity and Plan follow-up |
| `/admin/activities/[id]` | Details, role-aware actions (Mark done, Reschedule, Hand over / Reassign, Edit, Cancel, Reopen, Archive, Change links), linked records, follow-up chain, history |
| `/admin/contacts/[id]` (A12, new) | Contact details, leads and opportunities, activity timeline. Contact names now link here from the organisation and contacts lists |
| Organisation, lead and opportunity pages | "Activities and follow-ups" timeline. The organisation timeline includes activities of organisations merged into it (A14). Lead and opportunity pages show the next follow-up |
| Pipeline list (A16) | New columns "Next follow-up" and "Last interaction" |
| Lead qualification list (A16) | New column "Next follow-up" (includes follow-ups on the lead's opportunities) |
| Navigation (A15) | "Follow-ups" under Business development, with a count of the signed-in user's overdue and due-today follow-ups. No dashboard line. The nav note now reads "Tenders arrive in a later phase." |

## Who can do what (A6)

Enforced in the database functions and RLS. The UI hides what a role cannot do, but that is only a convenience.

| Action | Admin | Staff | Finance | Client |
|---|---|---|---|---|
| See activities, links, history (whole team) | Yes | Yes | No (0 rows) | No (0 rows) |
| Log an activity / plan a follow-up (for anyone) | Yes | Yes | No | No |
| Edit details and links | Any | Ones they created or own | No | No |
| Complete, reschedule | Any | Ones they own | No | No |
| Cancel | Any | Ones they own, or created while still planned | No | No |
| Hand over (assign) | Any to anyone | Their own, to someone else | No | No |
| Take someone else's activity | Yes | **No** | No | No |
| Reopen (with reason) | Any | Ones they own | No | No |
| Archive (with reason) | Yes | **No** | No | No |
| Delete | **No one** (refused even for the database owner) | | | |
| Read notices | Own only | Own only | No | No |
| Notification preferences | Own and others' | Own | No | No |

Finance is redirected from `/admin/activities` and `/admin/contacts` to `/admin/invoices` (allow-list); clients go
to `/client`. Every activity RPC refuses finance, client and signed-out callers with 42501.

## Migrations (DEV only)

| File | Contents | Rollback |
|---|---|---|
| `060_activities.sql` | `activities` (10 CHECK constraints for lifecycle, outcome, direction, dates and archive; `ACT-YYYY-NNNN`), `activity_links` (one active link per contact, lead or opportunity), `activity_history` (append-only); guard, history, no-delete and organisation-or-lead triggers; RLS (one `is_staff()` SELECT policy per table), SELECT-only grants | `down/060_activities.down.sql` (refuses unless `app.confirm_drop_activities='yes'`) |
| `061_activity_notices.sql` | `activity_notices` (recipient-only RLS, unique `dedupe_key`, never to the actor, read once, no delete), `staff_notification_preferences` | `down/061_activity_notices.down.sql` |
| `062_activity_functions.sql` | 12 callable SECURITY DEFINER RPCs with `search_path=public` (`save_activity`, `set_activity_links`, `assign_activity`, `reschedule_activity`, `complete_activity`, `cancel_activity`, `reopen_activity`, `archive_activity`, `mark_activity_notices_read`, `save_notification_preferences`, `activity_ids_for`, `activity_summaries`) and 15 internal helpers not callable by users; all audited | `down/062_activity_functions.down.sql` |

No existing table is altered, and no migration writes to an existing table outside its function bodies.
`merge_organizations` was not modified (A14). **No migration 063** and no email, digest, delivery table or cron
was created.

### DEV application, 15–16 Dec 2026 (UTC; 16 Dec in Kampala)

Runner `scripts/apply-migrations-060-062.mjs`. It allows only `--one` (one migration per run) or `--verify-only`, is
pinned to DEV `outuocpsotiozkpyksex`, and needs the write confirmation and a recovery snapshot no older than 6 hours
with intact hashes and row counts equal to live. Each migration runs in its own transaction, and a fingerprint of
every existing table (columns, rows, content hash) is compared before COMMIT. The runner's object checks and probes
were first rehearsed against PGlite (45/45).

1. Recovery snapshot `phase2c-reports/dev-snapshot-2026-12-15T21-21-37-294Z`: 73 tables, 5,985 rows, catalog 4,343
   entries, manifest sha256 `7abb3c32…cdf2fa`, project `outuocpsotiozkpyksex`. It matched the end of Phase 3 (18:12
   snapshot: 73 tables, 5,985 rows).
2. `--verify-only` before applying: dependencies present, nothing from 060–062 present, no digest objects. PASS 1/1.
3. **060** (sha256 `64dcad77…`): PASS 10/10. All 72 existing tables unchanged.
4. **061** (`3f6d39cf…`): PASS 8/8. All 72 existing tables unchanged.
5. **062** (`15061764…`): PASS 39/39, including 25 rolled-back probes with the real DEV profiles:
   - finance and client read nothing and are refused six RPCs and direct writes;
   - staff plans, reschedules and completes with a next follow-up (history `created, link_added, rescheduled,
     completed`), and the opportunity is unchanged;
   - timelines have no duplicates;
   - staff cannot take, complete or archive another person's follow-up;
   - admin archives;
   - one notice, readable only by its recipient;
   - cancel and reopen;
   - next action changes only when asked;
   - DELETE is refused even after `RESET ROLE`;
   - past due dates are refused;
   - DEV's Kampala date equals the app's (2026-12-16);
   - the probes left nothing behind, and no auth users were created (6 → 6).
6. Post-rollout snapshot `dev-snapshot-2026-12-15T21-24-54-518Z`: 78 tables, 5,985 rows, manifest `c5c1bfc0…`.
   - The only differences are the five new, empty tables and the schema catalog (4,343 → 4,643 entries).
   - The other 73 tables are identical (sha256), including `invoices` 284, `payments` 133, `receipts` 133,
     `projects` 48, `service_agreements` 17, `bookings` 48, `quote_requests` 0, `profiles` 6, `leads` 24 (website
     enquiries) and `audit_logs` 3,904.

### Walkthrough fixture and final DEV verification

- `scripts/phase4-dev-fixture.mjs`: signs in as the DEV admin test account and uses only the app's audited
  functions. It needs `PHASE2C_CONFIRM_DEV_WRITES` and refuses to run twice. It created fictional, labelled records:
  - organisation **Phase 4 Walkthrough Lodge (DEV test)** `3efa452f-1fe6-41cf-8f91-87d7361c9f7e`;
  - contact **Grace Walkthrough (DEV test)** `e000b18b-e196-4f65-9a7a-94914f50adc4`;
  - lead **LD-2026-0004** `9e347d03-8116-4297-9b3d-da05a91a8363`;
  - opportunity **OPP-2026-0004** `bc2c2898-a302-47bc-b6e2-bbde072607a5`.

  Earlier walkthrough records were not used or changed. LD-2026-0003 (Phase 3 fixture) is still unconverted.
- After the browser walkthrough:
  - `apply-migrations-060-062.mjs --verify-only`: **PASS 46/46** (log `phase2c-reports/phase4-final-verify.log`).
  - `apply-migrations-057-059.mjs --verify-only`: **PASS 36/36** (`phase4-057-059-verify.log`).
- Final snapshot `dev-snapshot-2026-12-15T21-42-55-339Z`: 78 tables, 6,049 rows, manifest `8b5b86eb…`.
  - Against the post-rollout snapshot, row by row: no existing row in any table was changed or removed.
  - **Added:**
    - the fixture: 1 organisation, 1 contact, 1 lead with 1 business, 2 lead history entries, 1 opportunity with 2
      opportunity history entries;
    - the walkthrough: 5 activities, 11 links, 19 history entries, 2 notices;
    - 17 audit entries;
    - counter increments, plus the new `activity` counter.
  - Unchanged (rows and sha256): finance, projects, agreements, bookings, quotations, profiles, website enquiries.
    No auth users were created.
- Real-account access (`scripts/phase4-rls-accounts.mjs`, after 062): **PASS 69/69**.
  - Signed out, finance and client: 0 rows (or 42501) from all five tables, refused all eight RPCs (42501), and
    refused direct UPDATE, INSERT and DELETE.
  - Admin and staff: can read, cannot write tables directly, and the read RPCs work.
  - Staff archive: refused (42501).

## Tests

| Suite | Result |
|---|---|
| `tests/activities-db.test.mjs` (PGlite, real migrations) | 25/25: schema and RLS, finance and client refused, kinds, creation rules, A3, business derivation, links, reschedule, complete, cancel, reopen, A6 permissions, ownership, archive and no delete, immutability, history and audit, notices and de-duplication, timelines (merged sources included and unchanged), summaries, Kampala time zones, pipeline independence, A8, archived records, rollback |
| `tests/activities-unit.test.ts` | 15/15: vocabulary matches the SQL, Kampala dates and due states, validation, payloads, list cells, history due moments |
| `tests/activities-actions.test.mjs` | 6/6: server actions against the real functions, role refusals, messages |
| `tests/phase2c-guard.test.mjs` | 17/17, including the new test that the 060–062 runner allows one migration at a time only, and that no `063*` migration exists |
| `tests/workspace-nav.test.ts` | 12/12: Follow-ups item and badge; route decisions for `/admin/activities`, `/admin/activities/[id]`, `/admin/contacts/[id]` for each role |
| Phase 1–3 database suites | Rollback loops now unwind 062–060 first; opportunities 26/26 |
| **Full suite** (`npm test`, final, `.next` removed first) | **967 tests, 966 pass, 0 fail, 0 cancelled, 1 skipped.** The skipped test is `pdf route output trace includes pdfkit standard fonts`, which skips without build output |
| `npx tsc --noEmit` (final) | clean, no output |
| `next build` (final) | succeeds; `/admin/activities` and `/admin/activities/[id]` built; no service key, `service_role` or database host in `.next/static` |
| PDF trace test after the build | **1/1 pass, 0 skipped** |
| `npm run lint` | not run (no ESLint configuration; pre-existing, see Phase 3) |

Logs (git-ignored): `phase2c-reports/phase4-final-test-run.log`, `phase4-final-tsc.log`, `phase4-final-build.log`,
`phase4-final-pdf-trace.log`, `phase4-final-verify.log`, `phase4-057-059-verify.log`, `phase4-rls-accounts.json`,
`phase4-dev-fixture.json`, `migration-060-062-report.*.json`.

## Browser walkthrough (DEV, all roles)

The dev server ran with `scripts/phase2c-dev-server.mjs` against DEV. There are 16 screenshots in
`phase2c-reports/phase4-screens/`.

| Role | Checked |
|---|---|
| Staff | Logged an outbound call from the opportunity page (outcome required: the form refused it empty) → ACT-2026-0001 on the timeline; opportunity history untouched. Planned an email follow-up for 18 Dec 10:00 with "Also make this the next action" → the opportunity's next action replaced, stage unchanged. The past due date was blocked. Planned a follow-up due today for the admin from the workspace (organisation picker, business derived) → ACT-2026-0003. On ACT-0003, which they created for someone else: only Edit, Cancel and Change links offered. Completed their own ACT-0002 with a next follow-up → ACT-2026-0004 in the follow-up chain. Received only their own notice (the admin's reopen) |
| Admin | Nav count 1 (due today) and "Notices 1 new"; the notice from staff, marked read. Reopened staff's ACT-0002: a short reason was refused with a message, a proper reason accepted; history kept the completion. Logged and archived a mistaken note (ACT-2026-0005): kept, read-only, hidden from the organisation timeline. Organisation timeline listed each activity once. Pipeline and lead list columns. Closed OPP-2026-0004 without decision: 3 follow-ups stayed planned and were flagged (A9); closed list "Still open after closing · 3 planned". Contact page timeline |
| Finance | `/admin/activities`, an activity page and a contact page all redirect to `/admin/invoices`; no Follow-ups nav item |
| Client | The same three routes redirect to `/client` |

**Fixed during the walkthrough** (commit `7043982`):
1. The pipeline list's "Last interaction" showed an empty link. The `Summary` type did not match the
   `activity_summaries` columns (`last_occurred_at`, no subject, no due time). As a result, timed follow-ups on the
   pipeline and lead lists would only have turned overdue at the end of the day. The fix is in the app only: it reads
   `due_time` and the subject from `activities` (RLS-checked); the database is unchanged. A regression unit test was
   added. Limitation: the test drives the cell functions, not `loadSummaries` against a database, because the action
   test stub has no `.in()`.
2. Hydration errors: the Cancel and Archive dialogs rendered inside a `<p>`.
3. History showed "due 17 Dec 2026, 23:59" for follow-ups with no time; it now shows "(end of day)".
4. Nav and tab counts are now announced as "Follow-ups, 1 due today or overdue" instead of "Follow-ups1".

## Known limitations and notes

- **Concurrency (not fully tested).** PGlite has one connection, so two people acting on the same activity at the
  same moment (for example, completing while someone reassigns) are only tested one after the other. Each RPC
  takes a row lock (`activity_lock`, `SELECT … FOR UPDATE`), but this was verified by reading the code, not under real
  concurrency. Notice de-duplication relies on the unique `dedupe_key`, which holds under concurrency by construction
  but was not tested that way. *Recommendation:* a two-connection test against a real PostgreSQL (a disposable
  container or DEV branch database, never production). Connection A locks and completes; B reassigns with a statement
  timeout, is shown to block, then sees the completed state and is refused or applies cleanly. Plus a double
  "complete" race and a notice de-duplication race. Run it in CI.
- **`merge_organizations` gap (A14, not fixed as instructed).** Merging leaves leads and opportunities, and now
  activities, on the merged source organisation. The surviving organisation's timeline includes activities from its
  merged sources, read-only, without moving them. Fixing `merge_organizations` should be its own change.
- **Phase 3 close-date check uses the database date (UTC).** Between 00:00 and 03:00 Kampala, closing an
  opportunity "today" is refused as a future date (seen in the walkthrough at 00:36; 15 Dec was used). Activities are
  not affected: their due checks use Kampala time and were verified on DEV.
- **The overdue count is computed on page load,** as approved; it does not update live while a page stays open.
- **Slow DEV round trips:** actions took several seconds against the remote DEV database. This is the environment,
  not Phase 4.
- **Dev-only overlay:** the Next.js dev indicator covers the sidebar's Sign out button in the dev server only.
- **DEV test data left in place (fictional):**
  - the Phase 4 fixture records above;
  - ACT-2026-0001…0005 (0005 archived);
  - OPP-2026-0004, closed without decision (no response), with 3 planned follow-ups kept open on purpose;
  - two notices (one read).

## Deferred (not built, as approved)

Daily digest and any email (A10, no migration 063); prospect or client email; bulk email; WhatsApp or SMS; calendar
sync; recurring follow-ups; attachments; time tracking; AI; a dashboard line; Phases 5–8; ESLint configuration; the
`merge_organizations` fix; production rollout.

## Commits

| Commit | |
|---|---|
| `a77ad37` | docs: Phase 4 plan (base of the branch) |
| `5df2b07` | activities and follow-ups database (migrations 060–062, rollbacks, database tests) |
| `b2e471a` | vocabulary, Kampala dates, validation and server actions |
| `fe90073` | Follow-ups workspace and activity detail page |
| `0495b18` | activity timelines and pipeline follow-up columns |
| `13c210b` | guarded DEV runner for migrations 060–062 |
| `606776d` | DEV fixture and real-account access check |
| `7043982` | walkthrough fixes (list summaries, history, markup, accessibility) |
| this document | docs: Phase 4 implementation record |

Not pushed, merged or deployed. Production untouched.
