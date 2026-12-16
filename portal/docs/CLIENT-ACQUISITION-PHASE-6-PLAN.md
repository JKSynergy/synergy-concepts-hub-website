# Client Acquisition: Phase 6 Plan, Proposals, Quotations and Handover to Delivery

**Status: plan approved.** All decisions R1–R24 were approved as recommended on 16 Dec 2026 (the owner's reply
"Yes"). Nothing in this plan has been built, migrated or changed in any database. Building it, and any change to
the DEV database, waits for a separate go-ahead and follows the DEV-only rules in §17.

The owner has not yet answered Q1–Q7 (§19). Until they do, the provisional defaults listed there apply.

---

## 1. Current architecture and repository findings

### 1.1 Repository state (checked 16 Dec 2026)

| Item | Finding |
|---|---|
| Current branch | `portal/client-acquisition-phase-5`; head `16ce29d` "docs(portal): Phase 5 implementation and DEV verification record" |
| Working tree | Clean, apart from this plan, which is untracked |
| Phases 1–5 lineage | All on this branch, unpushed. No Client Acquisition branch exists on the remote (it has `master`, `main` and unrelated feature branches) |
| Latest migration | `066_tender_activity_links.sql`. 051–066 are applied on DEV only; production has none of them |
| Phase 5 record | `docs/CLIENT-ACQUISITION-PHASE-5.md`. DEV verification: 71/71, 46/46 and 36/36. Full suite: 1008 pass, 0 fail. `tsc` and build clean |

**Recommended branch:** `portal/client-acquisition-phase-6`, created from `16ce29d` (check it has not moved first).
Following T22, this plan becomes the first commit of the new branch. Until then it stays uncommitted, so the Phase 5
branch keeps `16ce29d` as its last commit.

### 1.2 Checked: the records a proposal must connect to

| Record | Facts that matter for Phase 6 |
|---|---|
| `opportunities` (057) | One per lead and business. Stages run `proposal_preparation` → `proposal_submitted` → `follow_up` → `negotiation` → `decision_pending` → `won` / `lost` / `closed`. There are `estimated_value`, `confirmed_value` and `currency` columns, but **no proposal columns**. Stage moves go through `set_opportunity_stage`; reopening goes through `reopen_opportunity`. **Any staff member or administrator can edit any opportunity** (`save_opportunity` checks only for staff); owners and collaborators are for assignment, not access |
| `tenders` (063) | `bid_value` and `bid_currency` are entered by hand and fixed at approval. Phase 5 §13 promised that a Phase 6 proposal gets a nullable `tender_id`, and that its total is *offered* as the bid value but never copied without a click |
| `organizations`, `organization_contacts` (052) | `profiles.organization_id` links a client account to an organisation. The link is made only through `link_client_to_organization` (053) |
| `quote_requests`, `quote_reviews`, `quote_catalogs` (040) | The Capture Films public price engine. `quote_requests` cannot be changed (only its `booking_id` and `lead_id` links can be set); reviews are append-only |
| `service_packages`, `service_package_items` (037, 038) | Package templates. Each line has a section, description, detail, quantity, unit, unit price, and a `kind` of `charge` or `discount` (a discount has a negative price). Packages also hold scope included and excluded text, response targets and an annual discount |
| `service_agreements` (015, 038) | A contract with a proposal-style lifecycle: `draft → sent → accepted → active…`, with `sent_at`, `accepted_at`, the acceptor's name and title, and a signed PDF in the private `agreement-documents` bucket. **`client_id` is required** (it points to a profile) |
| `projects`, `invoices`, `bookings` (001) | **`projects.client_id` and `invoices.client_id` are required**; `bookings.client_id` is nullable. `invoices` has `project_id`, `currency`, `tax_rate` and `document_style`. `invoice_line_items` has the same shape as package lines |
| `document_counters` | Yearly counters for `invoice`, `receipt`, `sales_lead`, `opportunity`, `activity` and `tender` |
| PDFs | `@react-pdf/renderer` with `lib/pdf/pdf-theme.ts` (fonts, colours, `fmtDate`) and `brand-assets.ts` (one SCH logo mark and the e-signature). Routes: `/api/invoices/[id]/pdf`, `/api/receipts/[id]/pdf`, `/api/agreements/[id]/preview`. `next.config.ts` lists the fonts and images each PDF route needs in `outputFileTracingIncludes`, and a test checks this |
| Client accounts | Created only by an administrator: `/api/admin/clients`, which calls `createUser`, or `convertLead`, which sends an invitation. Nothing in Phases 1–5 creates accounts |

### 1.3 Earlier commitments that Phase 6 must honour

1. **Architecture D.4:** do not build a third pricing engine. Proposals are for one-off and bespoke work, reusing
   the package line shape and the PDF theme. Capture Films keeps its quote engine. Recurring work uses agreements.
2. **Phase 3 plan, §1.2 and risk 1:** delivery records need a client account. Phase 6 must decide how a won
   opportunity becomes a project or agreement **without automatically creating portal accounts**.
3. **Phase 3 plan, §4.5 (P4):** a won opportunity may be reopened only while nothing refers to it. From Phase 6 that
   check must cover linked projects, agreements and proposals.
4. **Phase 3 plan, §9:** add nullable `opportunity_id` to `bookings`, `projects` and `service_agreements`.
   `quote_requests` is not changed.
5. **Phase 5 plan, §13:** a proposal gets a nullable `tender_id`. Its total can be offered as the bid value, by a
   click only.
6. **All phases:** nothing is created automatically (accounts, clients, projects, invoices, agreements or
   relationships); fictional, labelled test data only; DEV only.

---

## 2. Existing features to reuse

| Need | Reuse |
|---|---|
| Line items | The shape and checks of `service_package_items` and `invoice_line_items`: section, description, detail, quantity, unit, unit price, charge or discount, position |
| Starting content | `service_packages`: copy a package's lines and scope text into a draft, with no live link afterwards |
| Numbering | `document_counters` with a new kind `proposal` (`PRO-YYYY-NNNN`) |
| PDF | `@react-pdf/renderer`, `pdf-theme.ts`, `brand-assets.ts`, and the tracing entry pattern with its test |
| Security | One `is_staff()` read policy per table; every write through a SECURITY DEFINER function that checks the caller and locks the row; history triggers; no deletes; `write_audit_log` |
| Recurring work | `service_agreements`, `create_agreement_from_package` and the existing agreement PDF and acceptance fields |
| Client accounts | `/api/admin/clients`, unchanged, and `link_client_to_organization` |
| Follow-ups | Phase 4 activities, linked to the opportunity or tender, using the existing "Plan follow-up" form |
| Files | The private bucket pattern hardened in Phase 5: signed upload, server-side checks, audited signed downloads |
| Runner and checks | The `apply-migrations-063-066.mjs` pattern: fingerprints, snapshot age, one migration at a time, rolled-back probes; and the role-account checks script |

## 3. Gaps

1. There is no way to write a priced proposal or quotation for a prospect inside the system. Today it is a Word or
   PDF file made outside it.
2. There is no record of which version was sent, when, at what price and on what terms.
3. No one approves a price before it goes out.
4. A won opportunity cannot be turned into a project or agreement unless someone repeats the details by hand.
5. Bookings, projects and agreements do not record the opportunity they came from, so the pipeline cannot show what
   a win turned into.
6. A won opportunity can be reopened even after delivery has started.

---

## 4. Proposed Phase 6 scope

| Area | In Phase 6 |
|---|---|
| **A. Proposals** | One record per proposal or quotation: `PRO-YYYY-NNNN`, belonging to an opportunity, a tender, or both. It has a currency, an owner and a status |
| **B. Versions** | Each revision is a version. A version is editable while in draft and **frozen once approved**: the lines, totals, terms and validity never change after that. A revision copies the last version into a new draft |
| **C. Content** | Cover details (addressee, title, reference); summary; scope included and excluded; deliverables; timeline; assumptions; payment terms; validity date; priced lines grouped by section; discounts; optional tax line; totals |
| **D. Approval** | Staff prepare. **An administrator approves the price** before anything is marked as sent. Self-approval is allowed and shown, as in Phase 5 |
| **E. PDF** | Server-rendered with the existing theme. A draft is watermarked "Draft, not for sending". An approved version always renders from its frozen data |
| **F. Sending and response** | Recorded by hand: sent date, channel and recipient. Then accepted (who, title, date, optional signed copy), declined (reason) or withdrawn. **The system sends no email** |
| **G. Pipeline and tender links** | Explicit offers, never automatic: move the opportunity to "Proposal submitted" when a version is sent; mark it won with the accepted total as the confirmed value; use the total as the tender bid value |
| **H. Handover to delivery** | An administrator-only handover on an accepted proposal. It uses an **existing client account** (or one the administrator creates separately with the current tools) to create a **draft project** (one-off work) or a **draft agreement** (recurring work), and optionally a **draft invoice** for the project. One transaction, audited, never automatic |
| **I. Links** | Nullable `opportunity_id` on `bookings`, `projects` and `service_agreements`; nullable `proposal_id` on `projects` and `service_agreements`. Read-only sections showing what an opportunity became |
| **J. Reopen guard** | A won opportunity cannot be reopened while a project or agreement links to it, or while it has an accepted proposal |
| **K. Capture Films** | `bookings.opportunity_id`, so existing Capture Films quotations (through their booking) appear on the opportunity, read-only. The quote engine is not changed |

## 5. Explicit exclusions

- Sending email, e-signature, client-portal viewing or acceptance, and online payment of deposits.
- Automatically creating client accounts, clients, projects, invoices, agreements or relationships. Every handover
  step is a click by an administrator.
- Changes to the Capture Films quote engine (`quote_*` tables, the catalogue, the public form).
- A new price catalogue or rate card. Prices are entered per proposal, or copied once from a package or an earlier
  proposal.
- Currency conversion, weighted pipeline, win-rate dashboards and reports (Phase 7).
- AI drafting or pricing suggestions.
- Linking Phase 4 activities directly to proposals: activities stay linked to the opportunity or tender (R14).
- Automatically filing the PDF into the tender's documents (R13). It is downloaded and uploaded by hand, as now.
- Cron jobs, notifications, and expiry emails.
- Production, pushing, merging and deploying.
- Fixing unrelated issues, including the documented `merge_organizations` limitation.

---

## 6. Recommended database design

### 6.1 `proposals` (the record)

| Column | Notes |
|---|---|
| `id`, `reference` | `PRO-YYYY-NNNN` (unique) |
| `opportunity_id` NULL → `opportunities` | at least one of `opportunity_id` and `tender_id` is required (R2) |
| `tender_id` NULL → `tenders` | if both are set, the tender's `related_opportunity_id` must be that opportunity |
| `organization_id` NOT NULL | copied from the parent and checked against it; it cannot change |
| `business` NOT NULL | the opportunity's business, or one of the tender's businesses |
| `doc_type` | `quotation` (a priced list with short terms) or `proposal` (full narrative and pricing). Same table, same flow (R3) |
| `title`, `contact_id` NULL (addressee, same organisation), `owner_id` | |
| `currency` | `UGX` or `USD`, fixed when the first version is approved; no conversion |
| `status` | `draft`, `in_review`, `approved`, `sent`, `accepted`, `declined`, `withdrawn` (§9) |
| `current_version` | the number of the latest version |
| `accepted_version`, `accepted_at`, `accepted_by_name`, `accepted_by_title`, `acceptance_note` | |
| `declined_reason`, `declined_note`, `withdrawn_reason` | reasons come from fixed codes (§9.3) |
| `created_by`, `updated_by`, `created_at`, `updated_at`, `archived_at`, `archived_by` | |

### 6.2 `proposal_versions`

| Column | Notes |
|---|---|
| `proposal_id`, `version` (1, 2…), unique together | |
| `summary`, `scope_included`, `scope_excluded`, `deliverables`, `timeline`, `assumptions`, `payment_terms` | text, length-limited, secret-pattern checked like 038 |
| `valid_until` DATE | required before approval (R7) |
| `tax_label`, `tax_rate` | optional, for example "VAT 18%"; `tax_rate` 0–100, default 0 (R8, Q2) |
| `subtotal`, `discount_total`, `tax_amount`, `total` | calculated by the database when a version is approved, then frozen |
| `source_package_id`, `source_version_id` | where the content was copied from (for information only) |
| `approved_by`, `approved_at`, `approved_by_owner`, `approval_note` | self-approval is recorded |
| `sent_at`, `sent_channel` (`email`, `hand_delivery`, `portal_upload`, `procurement_portal`, `other`), `sent_to`, `sent_note` | recorded by hand |
| `created_by`, `created_at` | |

**Freeze rule (a trigger):** once `approved_at` is set, nothing in the version or its lines can change. Only the
`sent_*` fields can be filled, once.

### 6.3 `proposal_items`

The same columns and checks as `service_package_items` and `invoice_line_items`: `version_id`, `section`,
`description`, `detail`, `quantity > 0`, `unit`, `unit_price`, `kind` (`charge` with price ≥ 0, or `discount` with
price < 0), `position`. There are at most 200 lines per version. Lines are replaced as a set while the version is a
draft (the `replace_service_package_items` pattern), and frozen with the version.

### 6.4 `proposal_history` (append-only)

Records: created, edited, line set replaced, submitted for review, returned, approved (self-approved or not),
sent, revised, accepted, declined, withdrawn, archived, restored, handover started, and each record created by the
handover. Each event stores who did it and when, and copies to `audit_logs`. History cannot be updated, deleted or
truncated.

### 6.5 Link columns on existing tables (all nullable, additive)

| Table | New column | Purpose |
|---|---|---|
| `bookings` | `opportunity_id` | Capture Films quotations reach the opportunity through their booking (Phase 3 §9) |
| `projects` | `opportunity_id`, `proposal_id` | what a win became; the reopen guard |
| `service_agreements` | `opportunity_id`, `proposal_id` | the same, for recurring work |
| `invoices` | **none** | a draft invoice made by the handover is linked through `invoices.project_id`, so finance tables keep their shape (R17) |

A trigger checks that a linked opportunity or proposal belongs to the same organisation as the client account's
`profiles.organization_id`. If the profile has no organisation, the handover links it first using the existing
`link_client_to_organization`, but only when the administrator ticks that option (R16).

### 6.6 Storage (only if R12 is approved)

A private bucket `proposal-documents`: PDF only, 10 MB, no object policies (the same rules as Phase 5's
`tender-documents`). It holds signed acceptance copies only. Generated PDFs are not stored: they are rebuilt from
the frozen version whenever asked for, and always come out the same.

---

## 7. Proposed migrations and rollback

| # | File | Contents | Rollback |
|---|---|---|---|
| 067 | `067_proposals.sql` | `proposals`, `proposal_versions`, `proposal_items`, `proposal_history`; checks, freeze and history triggers, no-delete, RLS, the `proposal` counter | refuses while proposals exist, unless `app.confirm_drop_proposals = 'yes'` is set after a backup |
| 068 | `068_proposal_functions.sql` | all RPCs (§8.2), the totals function, the transition rules | drops the functions only |
| 069 | `069_delivery_links.sql` | the link columns in §6.5 and their checks; the replaced `reopen_opportunity` with the delivery guard; `start_delivery_from_proposal` | refuses while any link is set; restores the Phase 3 `reopen_opportunity` exactly |
| 070 | `070_proposal_documents.sql` (if R12) | the bucket | **never deletes the bucket or any object**; it refuses while objects exist |

The guarded runner, fingerprints, snapshot rules and probes are the same as for 063–066. 069 changes existing
tables, so its fingerprint diff allows only the five new nullable columns. 069 replaces one Phase 3 function, so the
057–059 verification is re-run and must stay at 36/36.

---

## 8. Permissions

### 8.1 Tables

| | Admin | Staff | Finance | Client / signed out |
|---|---|---|---|---|
| Read proposals, versions, lines and history | all | all | **accepted proposals only**: the accepted version and its lines, no drafts (R18) | none |
| Direct insert, update or delete | refused | refused | refused | refused |

### 8.2 RPCs (all SECURITY DEFINER, `search_path = public`, 42501 when refused, row lock, history and audit)

| Function | Who |
|---|---|
| `create_proposal(p)` | admin; staff who can edit the parent: any staff member for an opportunity (Phase 3), the owner or team for a tender (Phase 5 T14). If both are linked, the tender rule applies |
| `save_proposal_version(id, p)`, `replace_proposal_items(version, items)` | the same, on a draft version only |
| `copy_package_into_proposal(version, package)`, `copy_proposal_version(version)` | the same |
| `submit_proposal_for_review(id, note)` | the same |
| `return_proposal(id, note)` | admin (sends it back to draft with a note) |
| **`approve_proposal_version(id, version, note)`** | **admin only**. It calculates and freezes the totals and records self-approval |
| `record_proposal_sent(id, version, channel, to, at, note)` | admin; editing staff (approved versions only) |
| `revise_proposal(id, note)` | admin; editing staff. Creates version n+1 as a draft. An earlier sent version stays on record |
| `record_proposal_response(id, outcome, …)` | accepted or declined: admin; editing staff. Accepting needs the acceptor's name and the version accepted |
| `withdraw_proposal`, `archive_proposal`, `restore_proposal` | withdraw: admin and editing staff, with a reason. Archive and restore: admin |
| `revoke_proposal_acceptance(id, reason)` | admin only, and only while no handover record links to the proposal |
| `record_proposal_download(id, version)` | anyone who may read it; writes the audit row before the PDF is built (R11) |
| **`start_delivery_from_proposal(id, client, options)`** | **admin only** (§10) |

### 8.3 Separation of duties

There may be only one administrator (Phase 5, Q3), so an administrator may approve their own proposal and run its
handover. Both are recorded and shown as *Self-approved*. A second administrator is never required.

---

## 9. Workflow

### 9.1 Statuses

| Status | Meaning |
|---|---|
| `draft` | being written; the current version can be edited |
| `in_review` | waiting for an administrator to approve the price |
| `approved` | the current version is frozen and may be sent |
| `sent` | the current version is with the client |
| `accepted` | the client accepted a named version (terminal unless an admin revokes it) |
| `declined` | the client said no (terminal; a new proposal is needed to try again) |
| `withdrawn` | we withdrew it (terminal) |

The validity date is shown as a computed **Expired** label when `valid_until` has passed on a sent proposal. There is
no stored status for it and no scheduled job (R7).

### 9.2 Permitted moves

`draft → in_review → approved → sent → accepted | declined`. In addition:
- `in_review → draft` (returned, with a note);
- `approved | sent → draft` (revision: version n+1);
- any non-terminal status `→ withdrawn` (with a reason);
- `accepted → sent` (admin revokes, with a reason, only before any handover).

An administrator may go `draft → approved` in one step, because self-approval is allowed. Accepting an expired
proposal needs a note.

### 9.3 Reason codes

| Declined | `price`, `scope`, `timing`, `chose_competitor`, `budget_withdrawn`, `no_response`, `other` |
|---|---|
| **Withdrawn** | `superseded`, `client_request`, `capacity`, `error`, `other` |

### 9.4 Offers to the parent (a click each, never automatic)

| When | Offer | Done through |
|---|---|---|
| A version is marked sent, and the opportunity is before `proposal_submitted` | "Move the opportunity to Proposal submitted" | the existing `set_opportunity_stage`, with its own checks |
| Accepted | "Mark the opportunity won, with a confirmed value of {total} {currency}" | the existing `set_opportunity_value` and `set_opportunity_stage` |
| Declined | "Record the opportunity as lost" (reason pre-selected) | `set_opportunity_stage` |
| Approved, with a tender linked, and the tender is in `preparing` | "Use {total} as the bid value" | the existing tender details editor (bid fields are fixed once the tender is approved) |
| Sent | "Plan a follow-up" (default: 7 days, Kampala time) | the existing activity form, linked to the opportunity or tender |

---

## 10. Handover to delivery

The handover is a single administrator-only screen on an accepted proposal:

1. **Client account.**
   - Choose an existing client account linked to the organisation (`profiles.organization_id`).
   - Or choose any other client account and tick "Link this account to {organisation}". This uses the existing
     link function.
   - **Accounts are never created here.** The screen links to the existing "Add client" page and says that the
     account must exist first (R15, Q4).
2. **What to create.** Each option is a tick box, and none is ticked by default:
   - **Draft project** (one-off work): title, description and target date from the proposal, `status = 'quoted'`.
     The project gets `opportunity_id` and `proposal_id`.
   - **Draft agreement** (recurring work): via the same steps as `create_agreement_from_package`, with
     `status = 'draft'`, the scope text and lines from the accepted version, and `opportunity_id` and `proposal_id`.
     Billing setup stays on the agreement page, as now.
   - **Draft invoice** (only with a draft project): lines copied from the accepted version, with the same currency
     and tax rate, `status = 'draft'`, numbered by the existing `generate_invoice_number()`, and linked through `project_id`.
     Nothing is sent or issued.
3. **One transaction.** All the chosen records are created, or none. Each is written to `proposal_history` and to
   `audit_logs` under the action name `proposal.handover`.
4. **Afterwards.**
   - The proposal page lists what was created, with links.
   - The handover cannot be repeated for a record type that already exists. A second project needs to be created on
     the project pages, as now.
   - The relationship prompt from Phase 3 is shown, and nothing changes unless the administrator chooses.

**What the handover never does:** create an auth user, send an invitation or email, change `organization_businesses`,
issue an invoice, take a payment, or activate an agreement.

---

## 11. PDF

- **Template.** `lib/pdf/proposal-template.tsx`, using the existing theme:
  - a cover block with the reference and version ("PRO-2027-0004 · Rev 2"), the date, the validity date, the
    addressee and the organisation;
  - the narrative sections;
  - a priced table by section with subtotals, discounts, the tax line and the total;
  - the payment terms and a signature block with the e-signature.
- **Branding.** The group mark (`sch-logo-mark-pdf.png`) and the business's full name from `business_units`
  (R10). Per-business logos are added only if they are supplied (Q5).
- **Route.** `/api/proposals/[id]/pdf?version=n`.
  - Staff and admin; finance only for the accepted version. Anyone else gets 404.
  - The PDF of an approved version is rebuilt from its frozen data, so it is the same every time.
  - A draft PDF is watermarked "Draft, not for sending".
  - The download is audited (R11).
- **Build.** The route is added to `outputFileTracingIncludes`, and the font-trace test is extended to cover it.

## 12. Pages and navigation

| Page | Contents |
|---|---|
| `/admin/proposals` | The list, with views (Mine, Drafts, Awaiting approval for admins, Sent, Expired, Accepted, All), filters by business and currency, and totals per currency (unweighted) |
| `/admin/proposals/[id]` | Header (status, version, validity, owner, parent links). The current version's editor: details, lines with running totals, and "Start from package" or "Copy from earlier version". The approve, send, response, revise and withdraw actions. The version list with PDFs. Handover (admin). History |
| Opportunity page | Sections "Proposals" (with Add proposal) and "Delivery" (projects, agreements and bookings linked), plus the offers in §9.4 |
| Tender page | A "Proposals" section and the bid-value offer |
| Project and agreement pages | A read-only line: "From PRO-… (OPP-…)" |
| Sidebar | Business development → **Proposals and quotations**, with a count of proposals awaiting approval (admin) plus your own sent proposals that expire within 7 days. Finance gets no link; their read access appears on the project and invoice context only (R18) |

---

## 13. Validation and testing

- **PGlite database tests:**
  - the schema, RLS for every role and every RPC;
  - the transition matrix;
  - the freeze trigger (no change after approval, including lines);
  - total calculation (charges, discounts, tax, rounding to 2 decimal places);
  - self-approval recorded;
  - the handover in one transaction (all or nothing), refusing without a client account, never creating
    `auth.users` rows, no change to `organization_businesses`;
  - the reopen guard;
  - organisation checks on the link columns;
  - rollbacks.
- **Unit tests:** validation, totals parity between TypeScript and SQL (property test), Kampala dates, and the
  vocabulary matching the SQL checks.
- **Action tests** with stubs, including signed-copy upload checks if R12 is approved.
- **PDF tests:** renders for a draft and an approved version; the same bytes for the same version (apart from the
  creation-date metadata, which is fixed); the trace entry.
- **Page tests:** queried columns exist; no server call into client-module functions (the Phase 5 guards).
- **Runner rehearsal** in PGlite; DEV runner one migration at a time; role-account checks for anon, admin, staff,
  finance and client, covering every RPC and the PDF route.
- **Regression:** 057–059 at 36/36 (this matters because `reopen_opportunity` is replaced), 060–062 at 46/46,
  063–066 at 71/71, the Phase 4 and 5 account checks, and the full suite with no failures.
- **Browser walkthrough** with all roles on fictional, labelled records:
  - prepare, approve (self-approved) and send;
  - revise and re-send, then accept;
  - offer stages to the opportunity;
  - hand over to a draft project and draft invoice using the existing DEV test client account;
  - confirm that no account or relationship was created;
  - confirm the reopen guard;
  - confirm finance sees the accepted version only, and the client sees nothing.
- **Not claimed:** concurrency (PGlite has one connection), email delivery (none is sent), antivirus scanning.

## 14. Security and data-integrity risks

| Risk | Mitigation |
|---|---|
| A sent price is changed afterwards | The freeze trigger. A revision always makes a new version; the old one stays visible |
| A price goes out without approval | `record_proposal_sent` refuses unless the version is approved. The PDF of an unapproved version is watermarked |
| The handover creates the wrong records, or duplicates | Admin only, one transaction, ticked options, a per-type no-repeat check, history and audit |
| Accounts are created by accident | The handover only links existing accounts; account creation stays on the existing admin page |
| Finance sees prospects' drafts | RLS limits finance to accepted proposals; tested per role |
| Totals in the PDF differ from the database | The PDF reads the frozen totals; property tests compare TypeScript and SQL totals |
| The reopen guard breaks Phase 3 behaviour | Only reopening a won opportunity with links changes. All other Phase 3 tests run unchanged |
| A rollback loses data | Down files refuse while data or links exist, and never delete stored objects |

## 15. Reporting (kept small; dashboards are Phase 7)

- Proposals list totals per currency, by status.
- On the opportunity: the latest proposal's total next to the estimated and confirmed values. Nothing is synced
  without a click.
- Nothing weighted, converted or forecast.

## 16. Effect on earlier phases

| Phase | Change |
|---|---|
| 3 | `reopen_opportunity` gains the delivery guard (069). The opportunity page gets two sections. No stage, value or transition rule changes |
| 4 | None. Activities are not linked to proposals |
| 5 | None to tables. The tender page gets a "Proposals" section and the bid-value offer |
| Finance | `projects`, `service_agreements` and `bookings` get nullable link columns. `invoices` is not changed. Invoices are only ever created as drafts, by an administrator, through the handover |

## 17. Implementation sequence (after approval)

1. Create `portal/client-acquisition-phase-6` from `16ce29d` (checked first), and commit this plan as its first
   commit.
2. Migrations 067–069 (and 070 if R12 is approved), with down files and PGlite tests.
3. Vocabulary, validation, totals, server actions and their tests.
4. Proposal list and detail pages, the line editor and the PDF template and route.
5. Opportunity and tender sections, the offers, the handover screen, and the project and agreement lines.
6. Navigation and the count.
7. A guarded DEV runner for 067–070, with rehearsal tests.
8. Role-account checks, then the browser walkthrough with all roles, then fixes.
9. The full suite, `tsc`, build, the PDF trace test, final DEV verification of all earlier ranges, and a snapshot
   comparison.
10. `docs/CLIENT-ACQUISITION-PHASE-6.md`, then the report. Stop for review. **No push, merge or deploy;
    production is not touched.**

---

## 18. Decisions (approved 16 Dec 2026: all as recommended)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| R1 | Build a proposal record (architecture question 4) | **Yes**: proposals with versions, lines and PDF | Keep proposals as uploaded PDFs on the opportunity |
| R2 | What a proposal belongs to | An opportunity, a tender, or both (at least one) | Opportunities only; tenders keep using uploads |
| R3 | Quotation and proposal | One table with `doc_type`; the PDF layout adapts | Two separate records |
| R4 | Numbering | `PRO-YYYY-NNNN`, with "Rev n" for versions | `QUO-` for quotations and `PRO-` for proposals |
| R5 | Who approves the price | Administrator only; self-approval allowed and shown | The owner approves their own proposal; no approval step |
| R6 | Freeze | The version is frozen at approval; changes need a revision | Frozen only once it is marked sent |
| R7 | Validity | `valid_until` is required; "Expired" is computed and shown, not stored; no job | A stored `expired` status set by a scheduled job |
| R8 | Tax | An optional rate and label per version, default none; prices exclusive of tax (Q2) | Always add VAT at 18% |
| R9 | Currency | UGX or USD per proposal, fixed at first approval; no conversion | Allow mixed currencies per line |
| R10 | PDF branding | Group mark plus the business name; per-business logos when supplied | Wait for per-business logos before building the PDF |
| R11 | Audit PDF downloads | Yes, as Phase 5 T19 | Audit approval and sending only |
| R12 | Signed acceptance copies | Upload to a new private `proposal-documents` bucket (migration 070) | No upload; record the acceptor and date only |
| R13 | Filing the PDF into a tender | Not in Phase 6 (download and upload by hand) | Generate it and register it in `tender-documents` with one click |
| R14 | Activities linked to proposals | No: link to the opportunity or tender (no Phase 4 change) | Add `activity_links.proposal_id` (replaces activity functions again) |
| R15 | Client accounts in the handover | **Only existing accounts**; creation stays on the existing admin page | Create the account inside the handover (with or without an invitation) |
| R16 | Linking an unlinked client account to the organisation | Allowed in the handover by an explicit tick, using `link_client_to_organization` | Refused; link it first on the client page |
| R17 | Invoices | A draft invoice is optional in the handover, only with a draft project, and linked by `project_id`; no new invoice column | No invoice from the handover; or a new `invoices.proposal_id` column |
| R18 | Finance access | Read accepted proposals and the accepted version's PDF; no list page, no drafts | No access (as Phase 5 T15); or read everything |
| R19 | Which staff can edit a proposal | The parent's rule: any staff member for an opportunity, the owner or team for a tender | Only the proposal's owner, plus administrators |
| R20 | Revoking acceptance | Admin only, with a reason, only before any handover | Never; a mistaken acceptance means a new proposal |
| R21 | Opportunity reopen guard | Refuse while a project or agreement links to it, or while it has an accepted proposal | Warn only |
| R22 | Capture Films | `bookings.opportunity_id` and a read-only view of the booking's quotations on the opportunity; proposals also allowed for bespoke Capture Films work | Leave Capture Films out of Phase 6 |
| R23 | Migration numbering | 067–069, plus 070 if R12 | Fold the bucket into 067 |
| R24 | Where this plan is committed | As the first commit of the Phase 6 branch, as with T22 | Commit it now on the Phase 5 branch |

## 19. Open questions for the owner (answered 16 Dec 2026: all provisional defaults accepted)

**Answered.** On 16 Dec 2026 the owner accepted all seven recommendations below, so each provisional default is now
the decision:
- **Q1:** 30 days, editable per proposal.
- **Q2:** no VAT line by default; tax is set per proposal. A per-business default rate is to be added only once VAT
  registration is confirmed.
- **Q3:** payment terms are written per proposal.
- **Q4:** the client account is created during the delivery handover, before it runs; nothing is created on acceptance.
- **Q5:** the group logo plus the business name.
- **Q6:** finance sees accepted proposals and their accepted versions only.
- **Q7:** no standard wording; terms are written per proposal.

The table below is kept as it was asked.

These answers become implementation defaults; none of them blocks the design. Until the owner answers, the
**provisional default** applies. Every default can be changed per proposal, and none needs a migration to change
later.

| # | Question | Why it matters | Provisional default |
|---|---|---|---|
| Q1 | How long is a quotation usually valid: 14, 30 or 60 days? | The default `valid_until` | 30 days from approval, editable |
| Q2 | Are any of the four businesses VAT-registered? Should prices show VAT, and at what rate? | The tax line defaults (R8) | No tax line; it can be added per version |
| Q3 | What are the usual payment terms, for example a 50% deposit with the balance on delivery? Do they differ by business? | The default payment terms text | Empty; written per proposal |
| Q4 | When a prospect accepts, does the administrator usually create the client portal account straight away, or only when the project starts? | Confirms R15 | R15 as approved: the handover uses existing accounts only |
| Q5 | Are there separate logos for Concepts Hub, Capture Films, Creative Hub and the Academy, or is the group mark used on every document? | R10 | The group mark plus the business name |
| Q6 | Should finance see accepted proposals at all? | R18 | R18 as approved: accepted versions only |
| Q7 | Is there standard wording (terms and conditions, exclusions) to include on every proposal? | Default text per business | None; written per proposal |
