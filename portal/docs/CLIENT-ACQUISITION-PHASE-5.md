# Client Acquisition: Phase 5, Supplier Opportunities, RFQs and Tenders

Branch `portal/client-acquisition-phase-5`, built on the approved plan commit `8c84ac4`
(`CLIENT-ACQUISITION-PHASE-5-PLAN.md`, decisions T1–T22, with the owner's Q1–Q5 answers as defaults). DEV only
(`outuocpsotiozkpyksex`). **Production was not accessed or modified. Nothing was pushed, merged or deployed.**

## What it does

- **A tender is its own record (T1).** RFQs, RFPs, ITTs, expressions of interest and supplier registrations are
  captured by hand (Q1: no scraping, feeds, email import or automated monitoring). Each gets a `TND-YYYY-NNNN`
  reference, an issuing organisation, a source, one to four Synergy businesses (one of them the lead), an owner and
  an optional team.
- **Lifecycle.** Identified → screening → assessing → decision pending → preparing → internal review → approved →
  submitted → evaluation → awarded or not awarded, with the closing states no bid, dismissed, withdrawn, cancelled
  by the issuer and lapsed. Only the permitted next steps are offered, and the database checks them again. Moving
  back needs a note. Dismissing and withdrawing need a reason. Reopening, archiving and restoring are for
  administrators only, with a reason.
- **Bid / no-bid assessment.** Ten criteria. Four are knockouts (pass or fail) and six are rated strong, partial,
  weak or unknown. The criteria produce a guide band: favourable, borderline, unfavourable, blocked or not enough
  information. Staff recommend. **An administrator decides.** The administrator also **approves the submission**,
  after which the bid value and type are fixed.
- **One administrator (Q3).** The administrator may decide and approve their own tender. Both are allowed,
  recorded (`decided_by_owner`, `approved_by_owner`) and shown as *Self-decided* / *Self-approved* on the page and in
  the history. A second administrator is never required.
- **Requirements checklist.** Mandatory and optional items, each with a status, assignee and due date. Bid
  securities and bonds are the checklist category *Security or bond*, with no financial fields (Q2). Readiness
  shows as "N of M mandatory ready". Only an administrator can waive a mandatory item, make it optional or remove it.
- **Documents.** Notices, addenda, drafts and submitted copies are uploaded to a private bucket, or recorded as
  links. Each document has categories, versions, and a "submitted copy" flag that is frozen once the submission is
  recorded. Documents are archived, never deleted.
- **Company document library (Q4).** It starts empty. The document types are incorporation/registration, TIN, tax
  clearance, trading licence, NSSF, VAT registration, company profile, portfolio, bank reference, insurance and
  other. Each document belongs to the group or to one business. Issue and expiry dates are optional; when both are
  set, expiry must be after issue. The library shows warnings at 30 days before expiry and flags expired documents.
  Administrators add, renew (new version), edit and archive; staff read and download. Attaching a library document
  to a tender pins the current version. The tender warns when an attached document expires before the submission
  deadline.
- **Businesses (Q5).** Any business can take part without a relationship with the issuer. Nothing ever creates or
  changes `organization_businesses`. On award, the page prompts **an administrator** to record the relationship by
  hand (T21). Staff see a note instead.
- **Nothing else is created (scope).** Tenders never create or change leads, opportunities, clients, projects,
  invoices, agreements or client accounts. The related lead and opportunity are context links only.
- **Activities (066).** Follow-ups and logged activities can be linked to tenders and appear on the tender's
  timeline, the issuer's timeline and the activities list. **Plan follow-ups** suggests follow-ups from the
  tender's dates (clarifications, site visit, internal review, the day before submission, the decision follow-up,
  registration renewal). Nothing is planned until it is ticked. Each follow-up becomes an ordinary activity owned
  by the tender owner.
- **Values.** Estimated, bid, cost and awarded amounts each keep their own currency. List totals are plain sums per
  currency; nothing is converted, combined or weighted.

## Screens

| Route | What |
|---|---|
| `/admin/tenders` | Views (Open, Mine, Awaiting decision and In review for administrators, Submitted, Closed, All), filters, per-currency totals, Add tender with a duplicate warning |
| `/admin/tenders/[id]` | Header (status, deadline, readiness, owner, Move), key dates, issuer and details, businesses and team, assessment, requirements, documents, values, approval and submission, outcome, activities and Plan follow-ups, history |
| `/admin/tenders/library` | Company documents: current, earlier versions, archived, expiry warnings |
| Organisation, contact, lead and opportunity pages | Read-only "Tenders and RFQs" / "Related tenders" sections. The organisation page includes merged sources and a "Registered supplier until …" line |
| Sidebar | Business development → **Tenders and RFQs**, with the `tender_attention_count()` badge. The "Tenders arrive in a later phase" note is removed. The finance allow-list is unchanged |

## Who can do what

| | Admin | Staff | Finance | Client / signed out |
|---|---|---|---|---|
| Read tenders and the library | yes | yes | no (redirected to invoices; RLS returns nothing) | no |
| Capture, edit, checklist, documents | yes | owner and team only | no | no |
| Recommend | yes | owner and team | no | no |
| Decide, approve, reopen, archive, restore | yes (own tender: self-decided / self-approved) | no (42501) | no | no |
| Library add, renew, archive | yes | no (42501) | no | no |
| Download (audited) | yes | yes | no | no |
| Direct table or storage access | refused | refused | refused | refused |

Every write goes through a SECURITY DEFINER function, which checks the role and the editing rights. The server
actions check them again first. Tables are read-only to `authenticated` with one `is_staff()` read policy each.

## Storage

Bucket `tender-documents`: **private**, 20 MB limit, PDF, DOCX, XLSX, PPTX, JPEG and PNG only. It has **no storage
object policies**, so nobody can list, upload, download or sign an object directly.

- **Upload.** The server prepares a signed upload URL for a fixed path (`<tender>/<doc>/<name>` or
  `library/<doc>/<name>`). After the upload, the server re-reads the stored object and checks its size, its type
  signature, and its extension against the type. OOXML files are refused if they contain macros, VBA, macro sheets,
  dialog sheets or ActiveX parts. The server records the SHA-256 and registers the document; on any failure it
  removes the object.
- **Download.** `record_document_download()` writes an audit row, then the server creates a 60-second signed URL.
- Files are **checked but not scanned for viruses**; the screens say so. No antivirus protection is claimed.
- Rollbacks never delete stored objects or the bucket.

## Migrations (DEV only)

| File | What | Rollback |
|---|---|---|
| `063_tenders.sql` | `tenders`, `tender_businesses`, `tender_team`, `tender_history`; guard, history, no-delete and append-only triggers; RLS | refuses while tenders exist unless `app.confirm_drop_tenders = 'yes'` after a backup |
| `064_tender_documents.sql` | assessment items, requirements, company documents, tender documents; `tender_assessment_band()`; the bucket | same guard; leaves the bucket and every object in place |
| `065_tender_functions.sql` | 25 callable functions and 14 internal helpers | drops functions only |
| `066_tender_activity_links.sql` | nullable `activity_links.tender_id`; link-kind checks include tenders; replaces 8 activity functions | refuses outright while any activity is linked to a tender |

### DEV application, 16 Dec 2026

The guarded runner `scripts/apply-migrations-063-066.mjs` applied the migrations one at a time, using recovery
snapshot `phase2c-reports/dev-snapshot-2026-12-16T02-13-32-664Z` (78 tables, 6,049 rows).

Its safeguards:
- the DEV ref is pinned and the database URL must match it;
- writes need typed confirmation, and the snapshot must be under 6 h old with its hashes intact;
- live row counts must equal the snapshot;
- each file must match its sha256 fingerprint (`scripts/migrations-063-066.sha256.json`);
- each migration runs in one transaction. Before COMMIT, its objects are checked and every existing table is
  fingerprinted (columns, rows, content). The only change allowed is 066's new nullable `activity_links.tender_id`;
  other storage buckets and objects must be unchanged.
- after 066, rolled-back probes run as the DEV test accounts.

| Step | Result |
|---|---|
| Baseline before: 057–059 / 060–062 verify | 36/36, 46/46; 063–066 none applied, no stray objects |
| 063 | 16/16, 77 existing tables unchanged |
| 064 | 19/19; bucket private, 20 MB, 6 types, no object policies, no policy applies to every bucket |
| 065 | 14/14 |
| 066 | 53/53 including 36 rolled-back probes; the probes left nothing behind |
| After: 057–059 / 060–062 / 063–066 verify | **36/36, 46/46, 71/71** |
| Phase 4 account checks (`phase4-rls-accounts.mjs`) | 69/69 |
| Phase 5 account checks (`phase5-rls-accounts.mjs`) | 113/113, using the real sign-in for anon, admin, staff, finance and client |

The Phase 5 account checks cover:
- direct table reads and writes;
- the RPCs;
- direct storage list, upload, sign and download, including a real stored object;
- the public object URL (refused, 400);
- a server-signed URL that returns the stored bytes, with the SHA-256 matching and nothing written to disk.

**Snapshot comparison after the walkthrough.** Every difference is explained:
- the eight new tables;
- one labelled organisation, *Phase 5 Walkthrough Water Board (DEV test)*;
- two labelled tenders, `TND-2026-0001` (awarded) and `TND-2026-0002` (preparing);
- one company document, and two stored test PDFs;
- one planned follow-up, with its link, history and notice;
- one numbering counter, and 26 audit rows.

`organization_businesses`, projects, invoices, agreements, profiles, leads and opportunities are unchanged.

## Tests

| | Result |
|---|---|
| `tests/tenders-db.test.mjs` (PGlite) | 22: schema, RLS, roles, lifecycle, self-decided and self-approved, checklist, documents, library, history, activity links, rollbacks |
| `tests/tenders-unit.test.ts` | 7: vocabulary parity with the SQL, band parity over 300 cases, Kampala dates, follow-up suggestions, values, file checks, validation |
| `tests/tenders-actions.test.mjs` | 7: server actions with storage stubs (macro-enabled and VBA files refused, objects removed on failure, audited downloads) |
| `tests/tender-runner.test.mjs` | 4: runner guards, fingerprints, the permitted table change, and a full PGlite rehearsal of its object checks and probes |
| `tests/tenders-pages.test.mjs` | 2: every column the pages and actions query exists, and server components never call client-module functions (mutation-tested) |
| `tests/workspace-nav.test.ts` | updated: the Tenders link and badge, no "later phase" note, finance has no link, admin and staff only |
| Full suite | **1008 pass, 0 fail, 0 skipped** (after the build; the build-dependent test runs) |
| `tsc --noEmit` | clean |
| `next build` | succeeds; the three tender routes are built; no service key, database URL, secret or `service_role` in `.next/static` (153 files scanned) |

**Concurrency was not tested.** PGlite is one connection, so races (two people moving or numbering the same
tender at once) were not exercised. The functions lock the tender row (`SELECT … FOR UPDATE`) and use the existing
document numbering, but this is not proven under concurrent load.

## Browser walkthrough (DEV, all roles)

- **Admin:**
  - added the labelled organisation and captured `TND-2026-0001`;
  - moved it through screening and assessing, with only the permitted moves offered;
  - rated ten criteria, one of them unknown with a note (band *Favourable*), and recommended;
  - **decided their own tender (shown as Self-decided)**;
  - added a mandatory requirement, uploaded a real PDF (stored privately with its SHA-256) and marked it ready;
  - set the values in UGX, moved to internal review, and **approved (Self-approved)**; the bid value was then fixed;
  - recorded the submission (the submitted copy is now *frozen*) and the award.
  - The award prompted the relationship and changed nothing; counts and hashes were checked before and after.
  - Then: added a group tax clearance document to the library (expires in 19 days, warning shown), created
    `TND-2026-0002` owned by staff, attached the library document (warning: it expires before the deadline), and
    used Plan follow-ups.
  - Saw the duplicate warning when capturing the same tender again, and cancelled.
  - Decided the staff tender (not self-decided). The badge showed 1, then cleared.
- **Staff:** moved, rated and recommended `TND-2026-0002`. Got no Decide button ("Awaiting an administrator's bid
  decision"). Has read-only access to the admin's tender, with no relationship prompt. The library is read-only.
- **Finance:** `/admin/tenders`, a tender page and the library all redirect to `/admin/invoices`. No Business
  development links.
- **Client:** all three redirect to `/client`.
- Passwords were served to the page once from a local one-shot helper and never displayed or logged.
- The file Download button was not clicked, to avoid saving a file in the browser; the signed-URL path was
  verified by the account-check script instead.

**Defects found by the walkthrough and fixed (commit `261e457`):**
- a server page called a function from a client module;
- the document tables use `uploaded_at`, not `created_at`, so documents did not list;
- assessment history showed `[object Object]`;
- the relationship prompt was shown to staff;
- the tenders badge had the follow-ups' screen-reader wording.

The full suite then caught tender links opening in a new tab (one-tab guard, commit `d536cfe`).

## Deviations from the plan (documented, not silent)

1. **066 replaced eight activity functions and two checks**, where the plan named five functions. The trigger
   functions `guard_activity`, `guard_activity_link` and `record_activity_link_history`, and `activity_create`,
   also had to learn about tender links. Their Phase 4 behaviour is unchanged: the Phase 4 tests pass unchanged and
   060–062 verify 46/46.
2. **The Phase 1–4 PGlite rollback tests** now reverse 066–063 first, because a full down chain must remove Phase 5
   before Phase 4.
3. **One shared lead-business trigger.** A single deferred trigger function checks the lead business on both
   `tenders` and `tender_businesses`. It reads the tender id through `to_jsonb(NEW) ->> 'tender_id'`, because only
   one of the two tables has that column.
4. **Activity link editor keeps tender links.** Saving an activity's links replaces the whole set, so the editor
   always sends an activity's existing tender links, even when the picker leaves them out. A save never drops a
   tender link silently.
5. **External notice links open in the same tab**, like the app's other external links (one-tab guard).

## Known limitations and notes

- **Concurrency:** single-connection PGlite only (see Tests).
- **No antivirus scanning.** Files are checked by type, signature, extension and macro content only.
- **Migration fingerprints** are of the files as checked out (LF line endings). A checkout that converts line
  endings would change the hashes; the runner then stops instead of applying.
- **DEV rollback of 066 now refuses:** the walkthrough left one follow-up linked to `TND-2026-0002`. That link must
  be reviewed before 066 can be rolled back on DEV. 063 and 064 refuse while tenders exist, unless confirmed after a
  backup.
- The documented `merge_organizations` limitation from Phase 4 is unchanged (not in scope). Tenders of a merged
  organisation are shown on the surviving organisation's page through `merged_into_id`; they are not moved.
- Tender links on activities are counted in the existing 20-link limit.

## Deferred (not built, as approved)

- Scraping, feeds, email import and automated procurement monitoring.
- Cron jobs, notifications and the email digest.
- AI.
- Phase 6: proposals, quotations, PDFs and line items.
- Automatic relationship, client, project, invoice or agreement creation.
- Weighted pipeline, currency conversion and new dashboards.
- Production.

## Commits

| Commit | |
|---|---|
| `01b9f96` | migrations 063–066 with rollbacks and tests |
| `22a8e02` | vocabulary, validation, file checks and server actions |
| `abad9c5` | tender list, detail and company document pages |
| `9d6a3b1` | tender sections on related pages and navigation |
| `8b78b1f` | guarded DEV runner with rehearsal tests |
| `6451634` | DEV account checks for tables, RPCs and storage |
| `261e457` | walkthrough fixes and new page tests |
| `d536cfe` | tender links open in the same tab |
| (this file) | implementation record |
