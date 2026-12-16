# Client Acquisition: Phase 6, Proposals, Quotations and the Handover to Delivery

Branch `portal/client-acquisition-phase-6`, built on the approved plan commit `03e4edb`
(`CLIENT-ACQUISITION-PHASE-6-PLAN.md`, decisions R1–R24 as recommended; the owner's answers to Q1–Q7 are recorded in
§19, commit `018fddf`, all provisional defaults accepted). DEV only (`outuocpsotiozkpyksex`). **Production was not
accessed or modified. Nothing was pushed, merged or deployed.**

## What it does

- **A proposal is its own record (R1, R3).** Proposals and quotations share one table (`doc_type`). Each proposal
  belongs to an opportunity, a tender, or both (R2), and gets a `PRO-YYYY-NNNN` reference. Each version is shown as
  "Rev n" (R4). The organisation, business and currency come from the parent and can be changed while the proposal
  is a draft. The currency is fixed at the first approval (R9).
- **Versions, lines and totals.**
  - Each version holds the narrative, the lines and the totals:
    - narrative: summary, what is included, deliverables, timeline, what is not included, assumptions and payment terms;
    - lines: up to 200, grouped by section, with discounts as separate lines;
    - totals.
  - The line editor shows running totals as a preview, calculated in whole cents.
  - **The database calculates the totals** (`proposal_compute_totals`) and **freezes the version at approval** (R6).
    The preview and the database agree on 2 fixed cases and 20 seeded random cases.
  - Tax is an optional label and rate per version, with no tax line by default (R8, Q2).
  - Validity defaults to 30 days and can be changed (Q1). "Expired" is calculated when shown; nothing is stored and
    no job runs (R7).
- **Lifecycle.** Draft → awaiting approval → approved → sent → accepted or declined, plus withdrawn. Only the
  permitted moves are offered, and the database checks them again (`proposal_move_allowed`).
  - **Only an administrator approves (R5).** An administrator may approve their own proposal; it is recorded and
    shown as *self-approved*.
  - A revision copies the version into a new draft.
  - Recording a response after the validity date needs a note.
  - Archiving and restoring are for administrators only, with a reason.
  - Revoking an acceptance is for administrators only, with a reason, and only before any handover (R20).
- **Packages.** A draft can start from a service package (copied once, then independent), or a package can be copied
  in later.
- **Offers to the parent (§9.4), a click each, never automatic.**
  - A sent proposal offers to move the opportunity to *Proposal submitted*.
  - An accepted one offers to mark it won with the accepted total.
  - A declined one offers to mark it lost with the decline reason.
  - The opportunity's own stage checks still apply, so a missing value or date is refused with the same message as
    on the pipeline.
  - On a tender in *preparing*, an approved proposal shows a note: its total can be typed in as the bid value. **The
    bid value is never written from a proposal.**
- **Handover to delivery (§10, R15–R17).** An administrator hands over an accepted proposal.
  - **Only an existing client account** can be used; no account is created (Q4: the account is created beforehand,
    on the existing Clients page).
  - Nothing is ticked by default. The administrator chooses any of:
    - a draft project (status *Quoted*);
    - a draft invoice with the accepted lines (it needs a project) and the same total;
    - a draft service agreement.
  - The records are created in one transaction, all or nothing.
  - An account not yet linked to the proposal's organisation is linked only if the administrator ticks the box (R16).
  - It never creates an account, sends anything, issues the invoice, takes a payment, activates the agreement or
    changes the organisation's business relationships. Afterwards, the Phase 3 relationship prompt is offered;
    **nothing changes unless the administrator chooses**.
- **Delivery links (R21, R22).**
  - New projects and agreements record `opportunity_id` and `proposal_id`. These are set only by the handover and
    never change.
  - Project and agreement pages show *From PRO-… Rev n (accepted PDF) · opportunity OPP-…*. Finance sees the
    reference and the accepted PDF only.
  - A won opportunity cannot be reopened while a project or agreement links to it or it has an accepted proposal.
  - Staff can link a Capture Films booking from the organisation's client accounts to an opportunity (and unlink it).
    The opportunity then shows those bookings' website quotations, read-only.
- **PDF (§11, R10, R11, Q5).**
  - Group mark plus the business name, the client block, the narrative, the lines by section, the discounts, tax and
    total, the payment terms, the Synergy signature (approved versions only), a client acceptance line, and page
    numbers.
  - A draft says *Draft, not for sending* in the header and footer and has no signature.
  - Every download is audited before the PDF is built.
  - The PDF is sent as an attachment with `Cache-Control: private, no-store`.
  - Finance gets only the accepted version (R18); everyone else gets 404.
- **Signed acceptance copies (R12).** A signed PDF can be uploaded to the private `proposal-documents` bucket
  (10 MB, PDF only, no storage policies). Uploads use a server-signed URL. The type, signature and size are checked;
  the object is removed if registration fails. Downloads use a 60-second attachment link and are audited.
- **Navigation.** *Proposals and quotations* is under Business development (admin and staff). Its badge counts
  proposals awaiting approval (for administrators) and the user's own sent proposals that have expired or expire
  within 7 days.

## Screens

| Screen | |
|---|---|
| `/admin/proposals` | List with views (mine, drafts, awaiting approval, sent, expired, accepted, all), filters, and per-currency sums that are never converted or combined |
| `/admin/proposals/[id]` | Header actions by status and role, details, line editor, versions with PDF links, delivery, history |
| Opportunity page | Proposals section, offers, Delivery (projects, agreements, bookings, booking quotations) |
| Tender page | Proposals section, bid-value note |
| Organisation page | Proposals section |
| Project and agreement pages | Read-only *From PRO-…* line |
| `/api/proposals/[id]/pdf` | The PDF |

## Who can do what

| | Admin | Staff | Finance | Client / signed out |
|---|---|---|---|---|
| See proposals | all | all | accepted ones and their accepted version only; no list page, no history | nothing |
| Create, edit drafts, lines, submit | yes | opportunity: any staff; tender: owner, team (R19) | no | no |
| Approve, return | yes (self-approval shown) | no | no | no |
| Record sent / response, revise, withdraw | yes | editors | no | no |
| Archive, restore, revoke acceptance, handover | yes | no | no | no |
| PDF | any version | any version | accepted version | 404 / 401 |

Pages for finance redirect to `/admin/invoices`, and pages for clients redirect to `/client`.
`proposal_attention_count` answers 0 to a signed-in non-staff user and reveals nothing. Signed-out callers cannot
execute it. Phase 5's `tender_attention_count` refuses instead; both are safe, and the difference is noted here.

## Migrations (DEV only)

| Migration | Contents |
|---|---|
| `067_proposals.sql` | 4 tables, RLS (one read policy each), guard, history, no-delete and append-only triggers, the status matrix |
| `068_proposal_functions.sql` | 16 callable SECURITY DEFINER functions, 9 private helpers |
| `069_delivery_links.sql` | 5 nullable link columns, link guards, the reopen guard, handover, revoke, booking link |
| `070_proposal_documents.sql` | the private `proposal-documents` bucket and the signed-copy functions |

Each migration has a down file in `supabase/migrations/down/`. They refuse unsafe data loss:
- 070 refuses while a signed copy exists, and never deletes the bucket or stored objects.
- 069 refuses while any link is set.
- 067 refuses while proposals exist, unless confirmed.

### DEV application, 16 Dec 2026

The guarded runner is `scripts/apply-migrations-067-070.mjs`:
- **DEV only:** the reference is pinned, and the database URL must match it.
- **One migration at a time:** there is no apply-all mode.
- **Recorded fingerprints:** the runner stops if a migration file differs from its recorded sha256.
- **Fresh snapshot required:** under 6 h old, with intact hashes, and live row counts equal to it.
- **Each migration runs in its own transaction.** Before COMMIT, the runner verifies the migration's objects. It also
  compares the columns, row count and content hash of every existing table. The only permitted change is 069's
  appended nullable link columns.
- **Other storage buckets and all stored objects** must stay unchanged.

Recovery point: `phase2c-reports/dev-snapshot-2026-12-16T07-03-29-364Z` (86 tables, 6,155 rows).

| Step | Result |
|---|---|
| verify-only before | 4/4 (dependencies present, nothing applied) |
| 067 | **16/16**: RLS, policies, 13 triggers, private helpers, no rows; 85 existing tables unchanged |
| 068 | **13/13**: 16 callable functions (definer, `search_path=public`, authenticated yes, anon no), helpers private |
| 069 | **15/15**: five nullable uuid links with RESTRICT references; no existing row linked; guards present |
| 070 | **48/48**: bucket private, 10 MB, PDF only, no storage policies, empty; then the rolled-back probes |
| verify-only after | **64/64** (probes run again, rolled back) |
| verify-only after the walkthrough | 62/64 at first, then **64/64** after the runner change below |

The probes ran as the DEV test accounts in transactions that were rolled back:
- finance and client are refused every write (42501);
- the full staff → admin → staff → admin lifecycle runs, ending in a handover to a draft project and invoice whose
  total equals the accepted version;
- self-approval is recorded;
- staff cannot approve or archive;
- history, deletion and frozen totals hold even against the database owner;
- direct storage writes are refused;
- the probes created no accounts and left nothing behind.

**Account checks with real sign-ins** (`scripts/phase6-rls-accounts.mjs`; public key and password, as the browser
signs in): **94/94**, run before and again after the walkthrough.
- Run with real accepted and approved proposals present, finance read exactly 1 proposal (the accepted one), its
  1 accepted version and that version's 2 lines, and no history.
- Client and signed-out users read nothing.
- Every direct table and storage write was refused, and every write RPC refused them with 42501.
- Staff were refused the administrator-only calls.

## Tests

| | Result |
|---|---|
| `tests/proposals-db.test.mjs` (PGlite) | 16: schema and RLS, lifecycle, self-approval, readiness, revision, the status matrix, roles, tender proposals, parent checks, package copy, the badge count, handover (2), bookings, signed copy, rollbacks |
| `tests/proposals-unit.test.ts` | 5: vocabulary matches 067, totals, formatting, validity, validation |
| `tests/proposals-totals.test.mjs` | 2: the move matrix against `proposal_move_allowed`; preview totals against `proposal_compute_totals` (2 fixed, 20 seeded random) |
| `tests/proposals-actions.test.mjs` | 6: server actions with storage stubs (role gate, flow, expired note, handover, signed copy, count and booking) |
| `tests/proposals-pages.test.mjs` | 5: every column the pages and actions query exists; server components never call client-module functions; the PDF document (frozen and draft); the PDF route's tracing and headers |
| `tests/proposal-runner.test.mjs` | 4: runner guards, fingerprints, the permitted table change, a full PGlite rehearsal of its object checks and probes, and both modes of the apply-time checks |
| `tests/pdfkit-fonts-nft.test.mjs` | extended: the proposal PDF route traces the standard fonts, brand fonts and logo |
| `tests/workspace-nav.test.ts`, `tests/pwa-portal.test.mjs` | updated: the new link and badge, finance has none; the PDF route is never cached by the service worker |
| Earlier phases' rollback tests | prefixed with the 070→067 down files |
| Full suite (`npm test`, after the build) | **1047/1047 pass**, 0 fail, 0 skipped |
| `tsc --noEmit` | clean |
| `next build` | succeeds; proposal pages and the PDF route built |

**Concurrency was not tested.** PGlite has one connection, so races (two people approving, revising or handing over
the same proposal at once) were not exercised. The functions lock the proposal row (`SELECT … FOR UPDATE`) and use
the existing document numbering, but this is not proven under concurrent load.

## Browser walkthrough (DEV, all roles)

Production build on `localhost`, pointed at DEV. All records are fictional and labelled *(DEV test)*.

- **Staff:**
  - created `PRO-2026-0001` (a quotation) from the open opportunity `OPP-2026-0003`;
  - added a line (5 × UGX 1,200,000.50) and a UGX 500,000 discount; the preview showed UGX 5,500,002.50;
  - set VAT 18% and payment terms; the preview showed UGX 990,000.45 tax and UGX 6,490,002.95 in total;
  - sent it for approval. Staff got no Approve button.
- **Admin:**
  - the badge showed *1 needs your attention*;
  - approved `PRO-2026-0001`, not self-approved. The database totals matched the preview to the cent, and the
    version froze;
  - recorded it as sent. The opportunity then offered *Proposal submitted*. Clicking it was refused with the
    opportunity's own message ("an estimated or agreed value; an expected close date"), and nothing changed;
  - recorded the acceptance ("Nothing was created automatically");
  - the opportunity offered *won* with UGX 6,490,002.95. This was not clicked, so the opportunity is still open;
  - **handover:** chose client A with no organisation link. The handover was refused until the link box was ticked.
    It then created a draft project (*Quoted*) and draft invoice `SCH-2026-0270` (2 lines, UGX 6,490,002.95).
  - Before and after the handover: accounts 6 → 6, profiles 6 → 6, organisation relationships unchanged (hash
    compared), projects +1, invoices +1, agreements unchanged, the opportunity still open. *Revoke acceptance*
    disappeared. The relationship prompt was shown and not clicked;
  - linked one test booking to the opportunity;
  - the project page showed *From PRO-2026-0001 Rev 1 (accepted PDF) · opportunity OPP-2026-0003*;
  - on tender `TND-2026-0002`, created `PRO-2026-0002` from the *Managed System Care* package (9 lines,
    UGX 1,000,000, scope and exclusions copied) and approved it as its owner: **self-approved**, shown before and
    after. The tender's bid value is still empty.
- **Finance:**
  - `/admin/proposals` and proposal pages redirect to `/admin/invoices`, and there is no Proposals link;
  - the project shows the origin line with only the accepted-PDF link;
  - the PDF route (fetched in memory, not saved) returned the accepted version as a 214 KB PDF, as an attachment,
    `private, no-store`; with no version it gave the accepted one; an unknown or malformed version gave 404.
- **Client A:**
  - proposal pages redirect to `/client`, and the PDF route gives 404;
  - the draft invoice is not listed and does not open ("Failed to load invoice");
  - the new *Quoted* project is listed, as for any project on a client's account (existing behaviour).
- **Signed out:** proposal pages go to the sign-in page, and the PDF route gives 401.
- **PDF layout:** rendered locally with the same template, fonts and brand assets from fictional data, then viewed
  as images. Both the approved and the draft layout are correct. No file was downloaded from the browser.
- **Passwords** were served to the page once from a local one-shot helper and never displayed or logged.

**Two sessions.** The walkthrough was run by the original session (port 3100), and finished in a session forked
from it (port 3101). Both used the same browser profile, so sign-ins switched under each other until the original
session stopped. Its report and the DEV audit log agree:
- original session: staff created and submitted `PRO-2026-0001`; admin approved, sent and accepted it; handover; the
  booking link; the first finance PDF fetches (07:18:49 and 07:18:51 UTC);
- fork: the second finance PDF fetches (07:19:06 and 07:19:08 UTC), `PRO-2026-0002` on the tender, the client,
  signed-out and PDF-layout checks.

Every Phase 6 audit entry on DEV is accounted for. The original session also saw the draft invoice page show the
total rounded to whole shillings (UGX 6,490,003); the stored value 6,490,002.95 is exact. This is the invoice page's
existing display, not part of Phase 6.

**Found by the walkthrough:**
- **Fixed:** the version heading read *draft* while a proposal was awaiting approval. It now reads
  *awaiting approval*.
- **Fixed:** R22's read-only view of linked bookings' quotations was missing from the opportunity page. It has been
  added. DEV has no website quotation attached to any booking, so the view was not seen with data; its queries are
  covered by the column test.
- **Not a defect:** after an action, the page updates 2–8 s after the success message on this machine. This comes
  from the portal's shared action helper (toast, then `router.refresh()`), not from Phase 6. It was not changed.

## Deviations from the plan (documented, not silent)

1. **The reopen guard is a trigger** (`opportunities_guard_delivery`), not a change to Phase 3's `reopen_opportunity`.
2. **070's down file never deletes the bucket** or any stored object; it only refuses while signed copies exist.
3. **The Phase 1–5 PGlite rollback tests** now reverse 070–067 first, because a full down chain must remove Phase 6
   before Phase 5.
4. **The plan said "extend" the font-trace test.** It exists as `tests/pdfkit-fonts-nft.test.mjs` and was extended
   with a second test for the proposal route.
5. **`proposal_attention_count` answers 0** to non-staff instead of refusing (see *Who can do what*).
6. **R22's booking-quotation view was added after the walkthrough** (see above).
7. **Two runner checks are apply-time only.** "No proposal rows created by the migration" (067) and "no existing
   record linked by the migration" (069) are strict while a migration is applied. Verify-only reports those counts
   for information, because after the walkthrough they count real records. Before this change, verify-only on DEV
   failed 62/64 on exactly these (2 proposals plus 14 history rows; the handover project and the linked booking).

## Known limitations and notes

- **Concurrency:** single-connection PGlite only (see Tests).
- **No antivirus scanning** of signed copies. They are checked by type, PDF signature and size only.
- **Signed-copy upload was not exercised in the browser** (it needs a file to be chosen). It is covered by the action
  test with the storage stub and by the DB test.
- **Migration fingerprints** are of the files as checked out (LF line endings). A checkout that converts line
  endings would change them; the runner then stops instead of applying.
- **DEV rollback state:**
  - 070 can be reversed (no signed copies exist);
  - 069 now refuses, because the walkthrough linked a project and a booking;
  - 067 refuses while the two walkthrough proposals exist, unless confirmed after a backup.
- **Client project page:** client project pages, including older ones, stayed on *Loading…* while the browser pane
  was hidden, so the client's view of the new project was not seen. The cause was not investigated; it is not
  specific to Phase 6.
- The documented `merge_organizations` limitation from Phase 4 is unchanged (not in scope).
- The original session's edits were reviewed and committed in `2b94acf`: the Link button no longer wraps, the
  runner's check label is corrected, and `scripts/phase6-rls-accounts.mjs` is new. The local preview's
  `.claude/launch.json` is local tooling and stays uncommitted.

## Deferred (not built, as approved)

- Sending proposals by email, e-signature and client-facing proposal pages.
- Filing the generated PDF into a tender's documents (R13): download and upload by hand.
- Activity links to proposals (R14): follow-ups link to the opportunity or tender.
- Default VAT rates, payment terms or standard wording per business (Q2, Q3, Q7): written per proposal for now.
- Per-business logos (Q5): the group mark plus the business name until logos are supplied.
- Automatic account, relationship, project, invoice or agreement creation.
- Weighted pipeline, currency conversion and dashboards (Phase 7).
- Production.

## Commits

| Commit | |
|---|---|
| `03e4edb` | plan (approved) |
| `0018fda` | plan correction (remote-branch note) |
| `c796f24` | migrations 067–070 with rollbacks and tests |
| `03a0bc3` | vocabulary, validation, totals preview and server actions |
| `c91eb8c` | pages, PDF route, pipeline wiring and the guarded DEV runner |
| `018fddf` | the owner's answers to Q1–Q7 |
| `c24e5c5` | walkthrough fixes (version heading, R22 booking quotations) and this record |
| `4f93594` | this record, commit reference |
| `2b94acf` | Link button layout, runner check label, `scripts/phase6-rls-accounts.mjs` |
| (the commit after `2b94acf`) | runner: the two apply-time checks are information in verify-only mode; this record updated |
