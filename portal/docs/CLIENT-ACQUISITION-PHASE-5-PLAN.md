# Client Acquisition: Phase 5 Plan, Supplier Opportunities, RFQs and Tenders

**Status: plan approved.** All decisions T1–T22 were approved as recommended on 16 Dec 2026 (owner's message
"Approve all"). Nothing has been implemented, migrated or changed in any database yet. Implementation, and any
DEV database change, waits for a separate go-ahead and follows the DEV-only rules (§18).

---

## 1. Current architecture and repository findings

### 1.1 Repository state (verified 16 Dec 2026)

| Item | Finding |
|---|---|
| Current branch | `portal/client-acquisition-phase-4` |
| Working tree | Clean (no uncommitted or untracked files) |
| **Latest Phase 4 commit** | **`5a6f469883eb4d068ad87b88b38d9db4f95a42ba`** "docs(portal): Client Acquisition Phase 4 implementation record" |
| Phase 4 commits | `5df2b07`, `b2e471a`, `fe90073`, `0495b18`, `13c210b`, `606776d`, `7043982`, `5a6f469` on top of the plan `a77ad37` |
| Phases 1–4 lineage | Linear on this branch: 28 commits ahead of local `master`. Phases 2 and 3 have no separate local branch; their commits are ancestors of this branch |
| Remote | Only `origin/master`. No `client-acquisition` branch was ever pushed |
| Latest migration | `062_activity_functions.sql` (all of 051–062 are applied on DEV; none on production) |
| Phase 4 record | `docs/CLIENT-ACQUISITION-PHASE-4.md`: DEV verify 46/46 (060–062) and 36/36 (057–059), full suite 966/967 with 1 build-dependent skip, tsc clean, build OK |

**Recommended branch:** `portal/client-acquisition-phase-5`, created from `5a6f469`. That is the head of this
branch; check that it has not moved before branching. This plan document is not committed: committing it to the
Phase 4 branch would change the "latest Phase 4 commit". See T22.

### 1.2 Verified: the Client Acquisition records

| Phase | Tables | Relevant facts |
|---|---|---|
| 1 (051–053) | `business_units` (4 fixed codes), `organizations`, `organization_businesses`, `organization_contacts` | `organizations.sector` already includes `government`, `ngo`, `education`, `healthcare`, `religious`, `hospitality`, `real_estate`, `corporate`. `lead_source` includes `procurement_notice`. Duplicate checks: `save_organization(..., p_confirm_duplicate)`, normalised name, website domain, phone key. Merging sets `merged_into_id` and archives |
| 2 (054–056) | `sales_leads`, `sales_lead_businesses`, `sales_lead_history` | `source` includes `procurement_notice`. Fit assessment: six criteria rated strong / partial / weak / unknown, a rule-based band, **no numeric score**. Values: `budget_min/max` + `currency IN ('UGX','USD')` |
| 3 (057–059) | `opportunity_stages` (12 fixed), `opportunity_stage_transitions`, `opportunities`, `opportunity_collaborators`, `opportunity_history` | **One opportunity = one business pursuing one qualified lead** (`sales_lead_id NOT NULL`, unique per lead and business). Stage entry criteria are CHECK constraints. Values are per opportunity with a single currency, never converted. **Approved decision P10: "procurement notices (Phase 5) will become leads first."** |
| 4 (060–062) | `activities`, `activity_links`, `activity_history`, `activity_notices`, `staff_notification_preferences` | Links accept exactly one of contact, lead or opportunity (`activity_links_one_target`). Due and overdue are computed on page load in Kampala time. No email or cron. In-app notices are specific to activities (`activity_id NOT NULL`) |

### 1.3 Verified: the security pattern (to keep)

- RLS on, one `is_staff()` SELECT policy per table. `authenticated` has SELECT only; `anon` has nothing.
- Every write goes through SECURITY DEFINER RPCs with `SET search_path = public`, guarded by `org_assert_staff()` or
  `org_assert_admin()`, which raise 42501.
- Append-only history tables (guard triggers) plus `write_audit_log`. Numbering uses `next_document_number(kind, prefix)`.
- Text fields are checked with `check_no_secrets_in_text`. Deletion is refused by triggers, and records are archived
  with a reason.
- Routes: finance is restricted to an allow-list (`FINANCE_ALLOWED_PREFIXES`); clients go to `/client`. Navigation
  lives in `lib/navigation/workspaces.ts`, and the layout computes badge counts.
- DEV tooling: `phase2c-guard`, snapshots, guarded one-migration-at-a-time runners, real-account RLS scripts.

### 1.4 Verified: file storage today

| Store | Use | Pattern |
|---|---|---|
| Supabase Storage `deliverables` (002, 035) | Project deliverables | Private bucket |
| Supabase Storage `finance-docs` (003) | Finance attachments | Private bucket |
| Supabase Storage `agreement-documents` (038) | Signed agreements | Private, **PDF only, 10 MB**, **no `storage.objects` policies**. The server action checks the role and issues a signed upload URL. The browser uploads directly. `registerSignedDocument` checks `info()` size and type, saves the path (`<record-id>/<file>`, CHECK-validated), and writes an audit entry. Downloads use a short-lived signed URL from a server action |
| Cloudflare R2 (`lib/delivery/r2.ts`) | Large client media deliveries | Separate system for big media |

Gaps relevant to tenders:
- (a) Replacing an agreement document **deletes the previous file**, so there are no versions.
- (b) The file type check trusts the declared content type; it never reads the file's first bytes.
- (c) No checksum is stored.

### 1.5 Verified: earlier intentions that conflict with this brief

| Source | Earlier intention | This brief | Treatment |
|---|---|---|---|
| Phase 3 decision **P10** | Procurement notices become sales leads first; every opportunity comes from a qualified lead | An integrated, non-duplicating tender workflow | **T1** |
| Architecture doc (permission table) | Finance has **read** access to "Tenders and RFQs" | Finance gets no access unless clearly justified | **T15**: recommend none |
| Architecture doc | A daily cron and digest email; `action_items` with a `tender_deadline` event | No unnecessary jobs or digests | **T13**: recommend no cron, as in Phase 4 |
| Phase 4 guard test | `tests/phase2c-guard.test.mjs` asserts that **no `063*` migration file exists** (the digest was not authorised) | New migrations are needed | **T20** |

### 1.6 Other relevant facts

- `quote_requests`, `quote_reviews` and `quote_catalogs` (039–040) are the existing Capture Films quotation intake.
  `service_packages` (036–038) and agreements are operational. **Phase 5 must not touch them**; Phase 6 owns proposals
  and quotations.
- Known `merge_organizations` gap (Phase 4 record): records stay on the merged source organisation. Tenders would
  inherit this. The organisation timeline already shows merged sources; the tender list should do the same (§14).
- Phase 3 close dates use the database date (UTC). Phase 5 must use Kampala time for every date rule.

---

## 2. Existing features to reuse

| Need | Reuse |
|---|---|
| Issuing organisation and contact | `organizations`, `organization_contacts`, including the duplicate check when creating an organisation from the tender form |
| Businesses involved | `business_units`; the same "exactly one primary" pattern as `sales_lead_businesses` |
| Team on a bid | The `opportunity_collaborators` pattern |
| Numbering | `next_document_number('tender','TND')` → `TND-2026-0001` |
| Assessment | The Phase 2 pattern: criteria rated strong / partial / weak / unknown, a rule-based band, no numeric score |
| Lifecycle | The Phase 3 pattern: fixed statuses, entry criteria as CHECK constraints, transitions checked in the RPC, reopen with a reason |
| History and audit | The append-only `*_history` pattern plus `write_audit_log` |
| Deadlines and reminders | **Phase 4 activities**: follow-ups linked to the tender, the nav count, notices for hand-overs. Derived "due soon" states computed on load in Kampala time |
| Documents | The `agreement-documents` flow (prepare, signed upload, register, signed download), hardened (§11) |
| Values | Value + `currency IN ('UGX','USD')` pairs, as in Phases 2 and 3; totals per currency, never combined |
| Roles and routes | `is_staff()`, `is_admin()`, the finance allow-list and the client redirect, unchanged |
| DEV verification | Guarded runner, snapshots, real-account script, fixture script, browser walkthrough |

## 3. Identified gaps

1. No record for an advertised or invited procurement opportunity: reference, type, issuer reference, deadlines,
   bid validity, submission method.
2. No structured eligibility or bid/no-bid assessment, and no decision with an approver.
3. No checklist of tender requirements (mandatory documents, forms, samples, bid security).
4. No versioned, auditable document store for Client Acquisition. Agreement documents overwrite and delete.
5. No reusable company document library (certificates, tax clearance, registration) with expiry dates.
6. No record of submitted bid value, submission confirmation, award value, or award and regret reasons.
7. Activities cannot be linked to a tender (`activity_links_one_target` allows only contact, lead or opportunity).
8. No supplier registration or prequalification status per issuing organisation.

---

## 4. Proposed Phase 5 scope

1. **Tenders register** ("Tenders and RFQs"): manual entry of RFQ, RFP, ITT, EOI, supplier registration or
   prequalification, corporate service request, partnership and other, with the full set of fields in §6.1.
2. **Screening and bid/no-bid assessment** with a recorded recommendation and an administrator's decision.
3. **Fixed lifecycle** from identification to outcome, with entry criteria and a transition matrix (§9).
4. **Requirements checklist** per tender, with readiness computed from it.
5. **Tender documents**: private, versioned, never deleted, audited (§11).
6. **Company document library** with expiry dates, reused across tenders (§11.4; T10).
7. **Commercial record**: estimate, submitted bid value, awarded value, optional expected cost; win and loss reasons
   (§6.11).
8. **Phase 4 integration**: link activities to tenders; an explicit "plan deadline follow-ups" helper (§12).
9. **Integration** with organisations (a tenders section), contacts, an optional origin lead, and an optional related
   opportunity (T1).
10. **Workspace pages and navigation** (§14), a role-checked database layer, tests, the DEV runner and DEV
    verification.

### 4.1 Opportunity sources (B)

#### 4.1.1 Supported in Phase 5: manual entry for every source

The `source` values cover direct invitations, email invitations, referrals, procurement portals, newspapers, issuer
websites, social media, existing clients and partners. Each has an optional `source_detail` and `source_url`. The
notice itself is uploaded as a `notice` document, or recorded as an external link.

#### 4.1.2 Quick capture

"Add tender" asks only for:
- type, title, issuer (pick an organisation or create one with the Phase 1 duplicate check);
- source;
- submission deadline, if known;
- lead business.

The record starts as `identified`. Everything else is filled in during screening.

#### 4.1.3 Automation: evaluated, not recommended for Phase 5

| Option | Feasibility | Security and legal implications | Recommendation |
|---|---|---|---|
| Scraping procurement or newspaper sites | Fragile (HTML changes, logins, CAPTCHAs) | Terms-of-service risk. A server fetching arbitrary URLs is an SSRF risk. Bot detection must not be bypassed | Not now |
| Public RSS or JSON feeds (if a portal offers one) | Possible later, per source | Fixed allow-listed hosts only, through a server job (would need a cron, which is excluded) | Re-evaluate in Phase 7 or 8 with a named feed |
| Email forwarding into the portal (inbound address) | Needs an inbound-mail provider and a webhook | Untrusted attachments, spoofing, personal data in email | Not now |
| Manual entry with a quick-capture form | Works today | None beyond normal input validation | **Phase 5** |

`source_url` is stored and shown as a link only. **The server never fetches it.**

---

## 5. Explicit exclusions

- Automated discovery: scraping procurement websites, RSS or API feeds, mailbox reading or forwarding (§4.1.3 explains
  why).
- Any email, SMS or WhatsApp to issuers, prospects or staff; digests; cron jobs; calendar sync.
- Proposal or quotation authoring, pricing or line items (Phase 6). Phase 5 stores final files and values only.
- Dashboards and analytics beyond list filters and simple counts (Phase 7). AI assistance (Phase 8).
- Automatic creation of projects, invoices, agreements, bookings, quotations, clients or portal accounts on award.
- Automatic changes to `organization_businesses` or the organisation lifecycle (manual prompt only, as in Phase 3).
- Weighted or probability-adjusted values. Currency conversion.
- Government-specific features (PPDA forms, e-GP integration, bid security instruments) beyond the generic fields
  that let them be added later.
- Virus scanning (not available in the current stack; see §17). Editing documents in the browser.
- The `merge_organizations` fix, ESLint configuration, production rollout, pushing, merging, deploying.

---

## 6. Recommended database design

Names and fields are proposals. All tables: RLS on, one `is_staff()` SELECT policy, SELECT-only grants, writes only
through RPCs, `updated_at` triggers where mutable, no DELETE (trigger), FKs `ON DELETE RESTRICT`.

### 6.1 `tenders` (the pursuit record)

| Column | Type / rule |
|---|---|
| `id` | UUID PK |
| `reference` | `TND-YYYY-NNNN`, unique |
| `tender_type` | CHECK `rfq`, `rfp`, `itt` (open tender), `eoi`, `supplier_registration` (registration or prequalification), `service_request` (corporate direct request), `partnership`, `other` |
| `title` | 3–200 chars, no secrets |
| `issuer_reference` | Issuer's own number, ≤ 120, NULL allowed |
| `organization_id` | **NOT NULL** → `organizations` (the issuer; T4). Must not be archived or merged at creation |
| `contact_id` | NULL → `organization_contacts`, same organisation (trigger) |
| `description` | Scope summary ≤ 8000 |
| `source` | CHECK `direct_invitation`, `email_invitation`, `referral`, `procurement_portal`, `newspaper`, `issuer_website`, `social_media`, `existing_client`, `partner`, `other` |
| `source_detail` | ≤ 300 (who referred, which portal) |
| `source_url` | https only, ≤ 500, display only (never fetched by the server) |
| `origin_lead_id` | NULL → `sales_leads` (T1) |
| `related_opportunity_id` | NULL → `opportunities`, same organisation (T1) |
| `district`, `location` | ≤ 80 / ≤ 300 (delivery location) |
| `published_on` | DATE NULL |
| `clarification_deadline_at` | TIMESTAMPTZ NULL |
| `site_visit_at` | TIMESTAMPTZ NULL; `site_visit_mandatory` BOOLEAN default false |
| `internal_review_due_on` | DATE NULL (must be on or before the submission deadline date) |
| `submission_deadline_at` | TIMESTAMPTZ (required from `assessing` onward; may be NULL for rolling supplier registration, T7) |
| `submission_method` | CHECK `email`, `portal`, `physical`, `other` NULL |
| `submission_address` | ≤ 500 NULL (email, portal name or physical address) |
| `opening_at` | TIMESTAMPTZ NULL (bid opening) |
| `bid_validity_days` | 1–365 NULL |
| `expected_decision_on` | DATE NULL |
| `estimated_value`, `estimated_currency` | Issuer budget or our estimate; paired NULL/NOT NULL; `currency IN ('UGX','USD')` |
| `value_basis` | CHECK `unknown`, `issuer_budget`, `our_estimate` |
| `status` | §9 (CHECK on a fixed list) |
| `status_reason` | Reason code for terminal statuses (§9.4) |
| `status_note` | ≤ 2000 |
| `owner_id` | → `profiles` (staff or admin), required from `assessing` |
| `recommendation`, `recommendation_note`, `recommended_by`, `recommended_at` | `bid`, `no_bid`, `need_info` |
| `decision`, `decision_note`, `decided_by`, `decided_at` | `bid`, `no_bid` (admin, §10.3) |
| `submission_approved_by`, `submission_approved_at` | Internal approval (§9) |
| `submitted_at`, `submitted_by`, `submission_confirmation` | `submission_confirmation` ≤ 300 (receipt number or email subject); late submission needs a note |
| `bid_value`, `bid_currency` | Paired; required to enter `approved` unless the type is `supplier_registration` or `eoi` |
| `expected_cost`, `cost_currency` | Optional; if set, the currency must equal `bid_currency` (T12) |
| `outcome_on` | DATE |
| `awarded_value`, `awarded_currency` | Paired; required for `awarded` when a bid value existed |
| `registration_valid_until` | DATE, only for an awarded `supplier_registration` |
| `outcome_note` | ≤ 2000 |
| `archived_at`, `archived_by`, `archive_reason` | Archive only (admin, reason ≥ 10 chars) |
| `created_by`, `created_at`, `updated_at` | |

**Constraints** (CHECK, mirroring Phase 3 entry criteria; detail in §9.3):
- `tenders_value_pairs`: every value/currency pair is both NULL or both NOT NULL.
- `tenders_deadline_order`: `published_on ≤ submission_deadline_at::date`; clarification ≤ submission; site visit ≤
  submission; `internal_review_due_on ≤` the submission deadline date.
- `tenders_stage_rules_*`: one CHECK per status group (owner and deadline from `assessing`; recommendation from
  `decision_pending`; decision = `bid` from `preparing`; approval and bid value from `approved`; submitted fields from
  `submitted`; outcome fields for terminal statuses).
- `tenders_registration_only`: `registration_valid_until` only for `supplier_registration`.
- `tenders_archive_reason`, `tenders_status_reason_valid` (reason codes allowed per status).

**Indexes:**
- `(status, submission_deadline_at)` WHERE `archived_at IS NULL`
- `(owner_id, status)`
- `(organization_id)`
- `(origin_lead_id)` and `(related_opportunity_id)`, both partial
- **unique `(organization_id, lower(issuer_reference))` WHERE `issuer_reference IS NOT NULL AND archived_at IS
  NULL`** (duplicate guard, T5)
- `(decision)` WHERE `status = 'decision_pending'`

### 6.2 `tender_businesses`

`tender_id`, `business` → `business_units`, `is_lead BOOLEAN`, `services` ≤ 300. PK `(tender_id, business)`.
Exactly one lead business, enforced by a deferred constraint trigger (Phase 2 pattern). Any of the four businesses
may be added whether or not it has an `organization_businesses` relationship with the issuer; registering or winning
a tender never creates or changes that relationship. On award, administrators are prompted to set it up manually (Q5,
T21). The set is frozen after
`approved`, unless an admin reopens.

### 6.3 `tender_team`

`tender_id`, `profile_id` (staff or admin), `team_role` CHECK `technical`, `financial`, `documents`, `reviewer`,
`other`, `added_by`, `added_at`, `removed_at`. Unique active `(tender_id, profile_id)`. Team members can edit
requirements and upload documents (§8). The owner is implicit and is not stored here.

### 6.4 `tender_assessment_items`

`tender_id`, `criterion` CHECK (§10.1 list), `rating` CHECK `strong`, `partial`, `weak`, `unknown`, or `pass`,
`fail`, `unknown` for knockout criteria, `note` ≤ 1000, `rated_by`, `rated_at`. PK `(tender_id, criterion)`. Each
change is written to history. A generated band is computed by an IMMUTABLE function over the items, as
`sales_lead_fit_band` does.

### 6.5 `tender_requirements` (checklist)

| Column | Rule |
|---|---|
| `id`, `tender_id` | |
| `category` | CHECK `eligibility`, `statutory_document`, `company_profile`, `experience`, `technical_proposal`, `financial_proposal`, `form`, `sample_or_portfolio`, `security_or_bond` (bid security, performance bond and similar; Q2), `site_visit`, `other` |
| `description` | 3–500 |
| `mandatory` | BOOLEAN |
| `status` | CHECK `pending`, `in_progress`, `ready`, `not_applicable`, `waived` |
| `status_note` | Required for `waived` and `not_applicable` (≥ 10 chars) |
| `assignee_id`, `due_on` | NULL; `due_on ≤` the deadline date |
| `position`, `created_by`, `created_at`, `updated_at`, `removed_at` | No delete; removal is a soft flag |

Waiving a **mandatory** requirement is admin only (§8). Readiness = the number of mandatory requirements that are
`ready`, `not_applicable` or `waived`, out of all mandatory requirements, computed on load. Submitting for internal
review needs every mandatory requirement to be in one of those states.

### 6.6 `tender_documents` (metadata; files in a private bucket)

| Column | Rule |
|---|---|
| `id`, `tender_id` | |
| `category` | CHECK `notice`, `addendum`, `clarification`, `technical_submission`, `financial_submission`, `supporting`, `submission_receipt`, `award_letter`, `regret_letter`, `other` |
| `requirement_id` | NULL → `tender_requirements` (same tender) |
| `title` | 3–200 |
| `storage_path` | `<tender-id>/<document-id>/<safe-name>`, CHECK regex as in 038, unique |
| `external_url` | https ≤ 500 |
| `company_document_id` | → `company_documents` (a specific library version, §11.4) |
| | **Exactly one** of `storage_path`, `external_url`, `company_document_id` (CHECK) |
| `original_name`, `mime_type`, `size_bytes`, `sha256` | Set at registration, from the server's own read |
| `version_of` | NULL → `tender_documents` (the first version); `version_no` ≥ 1; unique `(version_of, version_no)` |
| `is_submitted_copy` | BOOLEAN: the exact file sent to the issuer. Immutable once the tender is `submitted` |
| `uploaded_by`, `uploaded_at` | |
| `archived_at`, `archived_by`, `archive_reason` | Admin only. The file is kept |

Rows are immutable except for archive fields and `is_submitted_copy` (before submission). Index `(tender_id,
category)`.

### 6.7 `company_documents` (library, T10)

`id`, `business` NULL (NULL = group-wide), `doc_type` CHECK `incorporation`, `tin`, `tax_clearance`,
`trading_licence`, `nssf`, `vat_registration`, `company_profile`, `portfolio` (portfolio and previous work),
`bank_reference`, `insurance`, `other` (other supporting documents); `title`; `issued_on` NULL; `expires_on` NULL
(both optional, Q4; when both are set, `expires_on > issued_on`); `storage_path`;
`original_name`; `mime_type`; `size_bytes`; `sha256`; `version_of`; `version_no`; `superseded_at`; `uploaded_by`;
`uploaded_at`; `archived_at`; `archive_reason`.

Index `(doc_type, business)` WHERE not superseded and not archived. Admin manages the library; staff read and
download, and attach library versions to tenders.

### 6.8 `tender_history` (append-only)

`tender_id`, `event` CHECK covering: `created`, `edited`, `status_changed`, `owner_changed`, `team_added`,
`team_removed`, `business_changed`, `assessed`, `recommended`, `decided`, `requirement_added`,
`requirement_changed`, `requirement_removed`, `document_added`, `document_archived`, `approved`, `submitted`,
`outcome_recorded`, `reopened`, `archived`, `restored`. Also `from_status`, `to_status`, `field`, `old_value`,
`new_value` (JSONB, no secrets), `note`, `actor_id`, `created_at`. Guard trigger: insert only, from RPCs.

### 6.9 Relationships

```
organizations 1──* tenders *──1 organization_contacts (same org)
tenders 1──* tender_businesses *──1 business_units   (exactly one lead)
tenders 1──* tender_team *──1 profiles
tenders 1──* tender_assessment_items
tenders 1──* tender_requirements 1──* tender_documents
tenders 1──* tender_documents *──0..1 company_documents (version)
tenders *──0..1 sales_leads (origin)      tenders *──0..1 opportunities (related, T1)
tenders 1──* tender_history
activity_links *──0..1 tenders            (T11, extends Phase 4)
```

### 6.10 Storage

New private bucket **`tender-documents`**:
- `public = false`, size limit 20 MB (T9);
- `allowed_mime_types`: PDF, DOCX, XLSX, PPTX, JPEG and PNG (no macro formats, archives or executables);
- **no `storage.objects` policies**: all access through server actions with the service role (the 038 pattern).

The library uses the same bucket under a `library/` prefix. Separate buckets are an alternative (T9).

### 6.11 Commercial values (H)

| Value | When | Rule |
|---|---|---|
| Estimated value + currency, `value_basis` | Any time | Issuer budget or our estimate; may be unknown |
| Submitted bid value + currency | Required to enter `approved` (except `supplier_registration` and `eoi`) | Recorded manually. Phase 6 may later supply it, but never automatically (§13) |
| Awarded value + currency | Required for `awarded` when a bid value exists | May differ from the bid; may be in another currency (no conversion) |
| Expected cost + currency | Optional (T12) | Same currency as the bid. Margin is shown only when both exist in the same currency |
| Outcome reasons | Required for terminal statuses | Reason codes (§9.4) plus a note. Win factors are a multi-select (T17) |

Totals are always per currency (separate UGX and USD figures). There is **no weighted pipeline**: nothing in the
brief justifies probabilities, and Phase 3 already declined them (P8).

---

## 7. Proposed migrations and rollback strategy

Numbering depends on **T20** (recommended: 063–066). Every file is a single `BEGIN; … COMMIT;`, writes to no
existing table outside function bodies (except M4's `ALTER TABLE activity_links`), and has a `down/` file.

| # | File (proposed) | Contents | Rollback (`down/`) |
|---|---|---|---|
| M1 | `063_tenders.sql` | `tenders`, `tender_businesses`, `tender_team`, `tender_history`; constraints and indexes (§6); guard, append-only, no-delete and same-organisation triggers; RLS and SELECT-only grants | Refuses unless `app.confirm_drop_tenders='yes'` when any row exists; drops the tables; deletes the `tender` counter row |
| M2 | `064_tender_documents.sql` | `tender_assessment_items`, `tender_requirements`, `tender_documents`, `company_documents`; immutability and frozen-copy triggers; the `tender-documents` bucket (private, size and type limits, no object policies) | Refuses while rows exist unless confirmed. **Never deletes stored objects or the bucket**: files are listed in the DEV report for manual review |
| M3 | `065_tender_functions.sql` | All RPCs in §8 and internal helpers (lock, assert, band, transitions, history, audit); `REVOKE` from `PUBLIC` and `anon`; `GRANT EXECUTE` to `authenticated` for public RPCs only | Drops the functions only (no data) |
| M4 | `066_tender_activity_links.sql` | `activity_links.tender_id`, the new `activity_links_one_target`, the unique and lookup indexes; `CREATE OR REPLACE` of `guard_activity_link`, `activity_create`, `set_activity_links`, `activity_ids_for`, `activity_summaries` with unchanged signatures | Refuses while any tender link exists; restores the 060/062 definitions verbatim (copied into the down file) and drops the column |

**Application:** a new guarded runner `scripts/apply-migrations-063-066.mjs` on the 057–059 and 060–062 pattern:
- DEV project pinned, write confirmation;
- snapshot no older than 6 h with intact hashes and equal row counts;
- `--one` or `--verify-only` only;
- a fingerprint of every existing table compared before each COMMIT. M4 is expected to change the `activity_links`
  **columns only**, with rows and content unchanged; that exception is named explicitly, nothing else is allowed;
- rolled-back probes after M3 and M4, plus a storage probe;
- after M4, `apply-migrations-060-062.mjs --verify-only` must still pass 46/46, and 057–059 36/36.

Production: not touched. A production rollout would be a separate, separately approved step.

---

## 8. RLS and RPC permission matrix (I)

### 8.1 Tables (RLS)

| Table | Admin | Staff | Finance | Client | anon |
|---|---|---|---|---|---|
| `tenders`, `tender_businesses`, `tender_team`, `tender_history`, `tender_assessment_items`, `tender_requirements`, `tender_documents` | SELECT all | SELECT all (team-wide visibility, like Phases 2–4) | none (0 rows) | none | no grant |
| `company_documents` | SELECT all | SELECT all | none | none | no grant |
| Bucket `tender-documents` | via server action only | via server action only | refused | refused | refused |
| Any table: INSERT, UPDATE, DELETE | no grant | no grant | no grant | no grant | no grant |

### 8.2 RPCs (proposed; all SECURITY DEFINER, `search_path = public`, 42501 on refusal, row lock, history and audit)

"Editor" = the tender's owner or an active team member (T14).

| RPC | Admin | Staff | Finance / client / anon |
|---|---|---|---|
| `save_tender(p_id, p, p_confirm_duplicate)`: create; edit details | Any | Create; edit if editor | 42501 |
| `set_tender_businesses(p_id, p)` | Any (until `approved`; later by reopen) | If editor, until `approved` | 42501 |
| `set_tender_team(p_id, p)` | Any | If owner | 42501 |
| `assign_tender_owner(p_id, p_owner, p_note)` | Any | Own tender, to someone else | 42501 |
| `rate_tender_criteria(p_id, p)` | Any | If editor | 42501 |
| `recommend_tender(p_id, p_recommendation, p_note)` | Any | If editor | 42501 |
| `decide_tender(p_id, p_decision, p_reason, p_note)` | **Yes** | **No** | 42501 |
| `save_tender_requirement(p_id, p_tender, p)` | Any, including waiving mandatory items | If editor; cannot waive a mandatory item | 42501 |
| `register_tender_document(p_tender, p)` (called only after the server's upload checks) | Any | If editor; not after submission for submitted copies | 42501 |
| `archive_tender_document(p_id, p_reason)` | **Yes** | No | 42501 |
| `set_tender_status(p_id, p_status, p)`: moves in §9.2 | Any permitted move | Permitted moves, except admin-only ones (decision, approval, withdraw after approval, reopen) | 42501 |
| `approve_tender_submission(p_id, p_note)` | **Yes** (self-approval recorded, T16) | No | 42501 |
| `record_tender_submission(p_id, p)` | Any | If editor | 42501 |
| `record_tender_outcome(p_id, p)` | Any | If editor | 42501 |
| `reopen_tender(p_id, p_status, p_reason)` | **Yes** | No | 42501 |
| `archive_tender(p_id, p_reason)` / `restore_tender` | **Yes** | No | 42501 |
| `save_company_document(p)` / `archive_company_document` | **Yes** | No | 42501 |
| `attach_company_document(p_tender, p_company_document, p_requirement)` | Any | If editor | 42501 |
| `tender_summaries(p_ids)`: list helper (read) | Yes | Yes | 42501 |
| Document download (server action, signed URL) | Yes | Yes (all tenders, read) | refused |
| Delete anything | **No one**; refused by triggers, even after `RESET ROLE` | | |

### 8.3 Staff versus administrator in summary

Admin and staff only. **Finance and client get no access** through any path: no RLS rows, every RPC raises 42501,
the routes redirect, and no signed URLs are issued (T15).

- **Staff**:
  - any staff member can create and view tenders;
  - editors (owner or team member, T14) can edit;
  - editors assess and recommend;
  - editors manage the checklist (except waiving mandatory items) and upload documents;
  - editors submit for internal review, mark submitted and record the outcome.
- **Administrator only**:
  - the bid/no-bid decision;
  - approval for submission;
  - waiving a mandatory requirement;
  - reassigning another person's tender;
  - withdrawing after approval;
  - reopening terminal statuses;
  - archiving tenders and documents;
  - managing the company library.

### 8.4 Separation of duties

The person who approves a submission should not be its owner (T16). With few administrators this may block work, so
the recommendation is: allowed, but recorded, and shown as "self-approved" on the tender and in history.
The same applies to the bid/no-bid decision: an administrator who owns the tender may decide it, and it is recorded and
shown as "self-decided". A second administrator is never required (Q3).

---

## 9. Workflow and status transition design (D)

### 9.1 Statuses (fixed, like `opportunity_stages`)

| # | Code | Label | Meaning | Terminal |
|---|---|---|---|---|
| 1 | `identified` | Identified | Captured; not reviewed | |
| 2 | `screening` | Initial review | Is it relevant to us at all? | |
| 3 | `assessing` | Eligibility assessment | Rating criteria and requirements | |
| 4 | `decision_pending` | Awaiting bid decision | Recommendation made; administrator to decide | |
| 5 | `preparing` | Preparing bid | Decision is to bid; checklist and documents | |
| 6 | `internal_review` | Internal review | Submitted for approval | |
| 7 | `approved` | Approved to submit | Administrator approved the final pack | |
| 8 | `submitted` | Submitted | Sent to the issuer, with confirmation | |
| 9 | `evaluation` | Under evaluation | Issuer evaluating, clarification or shortlist | |
| 10 | `awarded` | Awarded ("Registered" for supplier registration) | Won | ✓ |
| 11 | `not_awarded` | Not awarded | Lost | ✓ |
| 12 | `no_bid` | Not pursued | Administrator decided not to bid | ✓ |
| 13 | `dismissed` | Dismissed at screening | Not relevant (staff may dismiss) | ✓ |
| 14 | `withdrawn` | Withdrawn | We stopped after deciding to bid | ✓ |
| 15 | `cancelled_by_issuer` | Cancelled by issuer | The issuer cancelled the process | ✓ |
| 16 | `lapsed` | Deadline missed | The deadline passed without a submission | ✓ |

### 9.2 Permitted moves (fixed in the RPC, T6)

```
identified → screening | dismissed | cancelled_by_issuer
screening → assessing | dismissed | cancelled_by_issuer
assessing → decision_pending | dismissed | cancelled_by_issuer | lapsed
decision_pending → preparing (admin decision = bid) | no_bid (admin) | assessing (need info)
preparing → internal_review | withdrawn | cancelled_by_issuer | lapsed
internal_review → approved (admin) | preparing (changes requested, note required)
approved → submitted | preparing (admin, changes) | withdrawn (admin) | lapsed
submitted → evaluation | awarded | not_awarded | cancelled_by_issuer | withdrawn (admin)
evaluation → awarded | not_awarded | cancelled_by_issuer | withdrawn (admin)
any terminal → (admin reopen, reason ≥ 10) → the last open status before it
```

- Moves are single steps. Skipping, for example from `identified` straight to `preparing`, is refused, so the
  assessment is never bypassed (T6).
- Nothing changes status automatically. When the deadline passes before submission, the tender is **flagged**
  "Deadline passed" (computed on load). A person records `lapsed`, or `submitted` with a late-submission note.

### 9.3 Required information per status (CHECK constraints)

| Entering | Requires |
|---|---|
| `screening` | owner |
| `assessing` | owner; a submission deadline (except rolling `supplier_registration`, T7); at least one business |
| `decision_pending` | every assessment criterion rated (`unknown` allowed, with a note); recommendation and note |
| `preparing` | `decision = 'bid'`, `decided_by`, `decided_at`, decision note |
| `internal_review` | every mandatory requirement `ready`, `not_applicable` or `waived`; at least one `technical_submission` or `supporting` document |
| `approved` | `submission_approved_by` (admin) and `submission_approved_at`; bid value and currency (except `supplier_registration` and `eoi`) |
| `submitted` | `submitted_at`, `submitted_by`, `submission_method`, and confirmation text **or** a `submission_receipt` document; a note if `submitted_at > submission_deadline_at`; the submitted copies are frozen |
| `awarded` | `outcome_on`; awarded value and currency (when a bid value exists); `registration_valid_until` for registration; win factors |
| `not_awarded` | `outcome_on`; reason code; note for `other` |
| `no_bid` | `decision = 'no_bid'` (admin); reason codes |
| `dismissed`, `withdrawn`, `cancelled_by_issuer`, `lapsed` | reason code and note |

### 9.4 Reason codes

| Group | Codes |
|---|---|
| no_bid / dismissed | `not_our_services`, `not_eligible`, `missing_documents`, `insufficient_capacity`, `deadline_too_short`, `value_too_low`, `commercial_risk`, `location`, `conflict_of_interest`, `strategic`, `other` |
| not_awarded | `price`, `technical_score`, `experience`, `non_compliance`, `late`, `incumbent`, `cancelled_award`, `no_feedback`, `other` |
| withdrawn | `capacity`, `commercial`, `requirements_changed`, `other` |
| win factors (multi) | `price`, `quality`, `portfolio`, `relationship`, `speed`, `local_presence`, `other` |

---

## 10. Bid/no-bid assessment design (C)

### 10.1 Criteria

**Knockout criteria** (pass / fail / unknown):
- `services_match` (we offer what is asked)
- `eligibility` (registration, location, category)
- `mandatory_documents_available`
- `deadline_feasible`

**Rated criteria** (strong / partial / weak / unknown):
- `relevant_experience`
- `technical_capacity` (people, equipment)
- `financial_capacity` (cash flow, bid security, payment terms)
- `delivery_capacity` (dates, location, workload)
- `commercial_attractiveness` (value, margin, strategic client)
- `risk` (rated as low / medium / high and shown as strong / partial / weak, so "strong" always means favourable)

Each criterion has a note. A government opportunity later needs no redesign: eligibility details go in the note and
in requirements such as `statutory_document` or `security_or_bond`.

### 10.2 Band (rule-based, no numeric score, like Phase 2)

- **Blocked**: any knockout criterion is `fail`.
- **Favourable**: all knockouts pass, and no rated criterion is `weak`.
- **Mixed**: no knockout fails, but at least one rated criterion is `weak` or a knockout is `unknown`.
- **Insufficient information**: more than half of the criteria are `unknown`.

A **recommendation** (`bid`, `no_bid`, `need_info`) is required with a note. If the band is *Blocked*, a `bid`
recommendation needs an override note of at least 20 characters. The admin can still decide to bid, recording why.

### 10.3 Decision

- **Who:** an administrator only (T8). Staff record the recommendation, and the admin's decision records approver,
  time and note.
- **Dismiss at screening:** the owner may dismiss a clearly irrelevant notice with a reason, without the admin. The
  admin can reopen it (T8).
- **Changing a decision:** after `no_bid`, only by admin reopen with a reason. Each decision is kept in history, so
  earlier decisions stay visible.
- **Visibility:** admins see an "Awaiting your decision" view and a count (§14). There are no notices (T13).

---

## 11. Document management design (F)

### 11.1 Flow (hardened version of 038)

1. `prepareTenderUpload(tenderId, {name, size, type, category, requirementId?, versionOf?})`:
   - a server action that checks the role and tender access (owner, team, admin; not archived; submitted copies
     frozen);
   - validates the declared size and type against the allow-list;
   - creates the path `<tender>/<new-uuid>/<safe-name>` and returns a signed upload URL and token from the service
     client.
2. The browser uploads directly to that signed URL. The file never passes through the Next.js server, which avoids
   body size limits.
3. `registerTenderDocument(...)`:
   - downloads the file with the service client and checks its size;
   - **checks the first bytes** (PDF `%PDF-`, ZIP signature for Office files, JPEG and PNG signatures) and rejects
     Office files with macros by inspecting the ZIP entry names;
   - computes **SHA-256**;
   - calls the RPC `register_tender_document`, which writes the metadata row, history and audit in one transaction.
     If the RPC fails, the object is removed (as in 038).
4. **Download**: `tenderDocumentUrl(id)` re-checks the role and returns a signed URL valid for **60 seconds**, served
   as `Content-Disposition: attachment`. Each download is written to `audit_logs` (T19).
5. **New version**: upload with `versionOf` → a new row with `version_no + 1`. The old file is kept and marked
   superseded in the UI. **Nothing is deleted.**
6. **Archive**: admin only, with a reason. The row and file are kept, hidden by default and shown under "Archived
   documents".
7. **Submitted copies**: when a tender becomes `submitted`, rows with `is_submitted_copy = true` become immutable
   (trigger). This is the record of exactly what was sent.

### 11.2 Access control

- No `storage.objects` policies, so authenticated users cannot list or read the bucket directly.
- The service key stays server-side (`lib/supabase/admin`); the browser only ever sees single-object signed URLs.
- Paths are validated by CHECK and in code (no `..`, fixed prefix).

### 11.3 Auditability

The metadata row, `tender_history` (`document_added`, `document_archived`) and `audit_logs` (upload, version,
archive, download if T19) together give who, what, when and the SHA-256.

### 11.4 Company library (T10)

- Library documents are versioned the same way.
- Attaching one to a tender creates a `tender_documents` row pointing at that **specific version**, so a later
  renewal does not change what was submitted.
- Expiry is computed on load: "Expired" and "Expires in N days" (default 30) on the library page. A warning appears
  on any tender whose deadline falls after an attached document's expiry.

### 11.5 Capacity

Supabase Storage quotas depend on the plan. Before the DEV rollout, check the project's storage plan and current usage
(read-only). There is a 20 MB per-file cap, and only final documents are kept, not drafts (T9).

---

## 12. Phase 4 activity integration (G)

### 12.1 Linking activities to tenders (T11)

This requires extending Phase 4 in a new migration:
- add `activity_links.tender_id` → `tenders`, and change `activity_links_one_target` to `num_nonnulls(contact_id,
  sales_lead_id, opportunity_id, tender_id) = 1`, with a unique active index per `(activity_id, tender_id)`;
- extend `guard_activity_link`: the tender must not be archived and must belong to the activity's organisation (the
  issuer);
- `CREATE OR REPLACE` `activity_create`, `set_activity_links`, `activity_ids_for` (kind `tender`) and
  `activity_summaries` (kind `tender`), keeping their signatures; update the matching TypeScript validation (`tenders`
  array, `MAX_LINKS` unchanged).

The Phase 4 tests must pass unchanged, plus new tender cases.

### 12.2 Deadlines

Deadlines are **fields on the tender** (clarification, site visit, internal review, submission, opening, expected
decision). They are facts about the procurement, not tasks. Due states are computed on load in Kampala time:
- "Clarifications close in 2 days";
- "Submission today 10:00";
- "Deadline passed".

### 12.3 Reminders: an explicit helper, never automatic

A "Plan follow-ups" button on the tender suggests planned activities, owned by the tender owner and linked to the
tender. The user ticks and adjusts them before anything is created:
- submit clarification questions, 2 days before the clarification deadline;
- attend the site visit, at the site-visit time;
- internal review, on the internal review date;
- submit, 1 day before the deadline;
- follow up on the decision, at the expected decision date or 14 days after submission;
- renew the registration, 30 days before `registration_valid_until`.

All of these are ordinary Phase 4 follow-ups: same nav count, notices on hand-over, same permissions.

### 12.4 No scheduled job or digest

Every reminder is either a computed state or a follow-up that a person chose to plan. No need for a job has been
shown (T13).

### 12.5 Timelines

Activities linked to a tender appear:
- on the tender page;
- on the issuer organisation's timeline (already, through the organisation);
- on linked contacts.

`activity_summaries('tender', …)` gives the tender list's "Next follow-up" and "Last interaction" columns, the same
as the pipeline.

---

## 13. Phase 6 integration boundaries

| Belongs to Phase 5 | Belongs to Phase 6 |
|---|---|
| Requirement items "technical proposal" and "financial proposal" with status, assignee and due date | Writing those proposals: templates, sections, pricing tables, quotation numbering, approval of prices |
| Uploading the **final** files and marking submitted copies | Generating PDFs |
| `bid_value` and `bid_currency` entered by hand | Calculating totals from line items |
| Company profile and portfolio as library documents | Portfolio selection tooling, case studies |

**Future link (designed now, built in Phase 6):** Phase 6 proposal or quotation records get a nullable `tender_id`.
- A Phase 6 total may be *offered* as the bid value. It is never copied without a click.
- Phase 5 tables need no change for this, apart from Phase 6 adding a `tender_documents.category` value if needed.
- Existing Capture Films quotations (`quote_requests` and related) are not touched in Phase 5.

---

## 14. UI pages and navigation changes

| Page | Contents |
|---|---|
| `/admin/tenders` "Tenders and RFQs" | Views: Open (sorted by deadline), Mine, Awaiting decision (admin), In review (admin), Submitted and under evaluation, Closed, All. Filters: type, business, status, sector (from the organisation), source, deadline window, search (reference, title, issuer, issuer reference). Columns: reference and title, issuer, type, lead business, status, deadline with due state, readiness, estimated or bid value (per currency), owner, next follow-up. Per-currency totals of open estimated and submitted values, **as plain sums, never combined or weighted** |
| "Add tender" dialog | Quick capture (§4.1.2), organisation picker with "create organisation" and the duplicate check, warning on a duplicate issuer reference or a similar title |
| `/admin/tenders/[id]` | Header (status, deadline, readiness, owner, move button showing only permitted moves); Key dates; Issuer and contact; Businesses and team; Assessment (criteria, band, recommendation, decision); Requirements checklist; Documents (by category, versions, submitted copies); Submission; Outcome and values; Related lead and opportunity; Activities and follow-ups with "Plan follow-ups"; History |
| `/admin/tenders/library` | Company documents by type and business, with expiry states. Admin manages; staff read and download |
| Organisation page | New "Tenders" section: tenders issued by this organisation, including merged sources; supplier registration status ("Registered supplier until …") |
| Contact page | Tenders where the person is the contact |
| Lead and opportunity pages | "Related tender" line when linked (T1) |
| Navigation | Business development: Lead qualification, Sales pipeline, Follow-ups, **Tenders and RFQs**. The count is the number of my open tenders with a submission deadline within 7 days or passed, plus, for admins, tenders awaiting their decision or approval (T18). The note "Tenders arrive in a later phase." is removed. **No dashboard line** (as in Phase 4) |
| Finance and client | No change: `/admin/tenders*` is not in the finance allow-list and redirects; clients go to `/client` |

---

## 15. Reporting requirements

**Phase 5 itself:** list filters, per-currency totals on the list, readiness, and due states. No charts.

**Requirements recorded now so that Phase 7 can report without changing the schema:**
- Counts by status, type, sector, business, source and month.
- Bid rate: decisions to bid ÷ tenders decided.
- Win rate by count: awarded ÷ (awarded + not awarded). Values per currency only.
- No-bid and loss reasons; win factors.
- Time from identified to decision, and from decision to submission. Submissions within 24 hours of the deadline.
- Deadlines missed (`lapsed`).
- Library documents expiring within 30 and 60 days.
- Supplier registrations by issuer and validity.
- Tender and sales pipeline shown side by side and never summed together. Where a tender has a related opportunity
  (T1), Phase 7 must show it once, not twice. This rule is recorded for Phase 7.

All of these come from `tenders`, `tender_history` (timestamps of moves), `tender_businesses` and
`company_documents`. No denormalised reporting tables.

---

## 16. Validation and testing strategy

| Layer | Tests |
|---|---|
| PGlite database tests (real migrations 051 to the Phase 5 migrations) | Schema, RLS and grants; finance, client and anon refused on every RPC and table; numbering; organisation and contact rules; duplicate issuer reference; every permitted and refused move (full matrix); entry criteria per status; band computation; recommendation override; admin-only decision, approval, waiver, reassign, withdraw, reopen, archive; staff limits (team member versus non-member); checklist readiness gate; document metadata immutability and frozen submitted copies; version chains; library versions pinned; value and currency pairs; currencies never combined in summaries; no DELETE even after `RESET ROLE`; history and audit for every RPC; activity links to tenders and all Phase 4 behaviour unchanged; `activity_ids_for` and `activity_summaries` for tenders; merged-organisation listing; Kampala deadline states; rollback of each migration |
| Server-action tests (stub plus real functions) | Validation messages; role refusals; upload prepare and register paths with a stubbed storage client: wrong first bytes rejected, oversize rejected, macro Office files rejected, object removed on RPC failure, signed URL only after the role check |
| Unit tests | Vocabulary matches the SQL CHECKs; band rules; due states; readiness; value formatting per currency; reminder-suggestion dates |
| Navigation tests | Item, badge, route decisions for every role on `/admin/tenders*` |
| Guard and runner tests | The Phase 5 runner allows one migration at a time; snapshot age, hashes and project checks; the 063 rule as decided in T20 |
| DEV | Guarded runner with rolled-back probes; storage probe (signed upload as staff, register, signed download; finance and client get no URL; anon cannot read the object directly; non-allow-listed type rejected); real-account RLS script; fixture script (fictional, labelled); browser walkthrough with all roles; snapshot comparisons. The probe file is removed afterwards and recorded |
| Final | Full suite, `tsc`, build (no service key in `.next/static`), PDF trace test after the build |

**Known testing limit:** PGlite has a single connection. Concurrent moves (two people approving or submitting at
once) are tested in sequence only. Every RPC will use `SELECT … FOR UPDATE` on the tender, as Phase 4 does. As before,
a two-connection test on real PostgreSQL is recommended (never production).

---

## 17. Security and data-integrity risks

| Risk | Mitigation |
|---|---|
| Leak of bid prices or documents to finance, clients or the public | No finance or client access (T15); private bucket without object policies; 60 s signed URLs after a role check; no tender data in client-facing pages |
| Malicious uploads (macros, disguised executables) | Allow-list, magic-byte check, macro-format rejection, attachment disposition, 20 MB cap. **No antivirus scanning is available**, so staff should open downloaded files with normal care. Recorded as a known limitation |
| Trusting the declared content type (existing 038 gap) | Server-side first-byte check in Phase 5; the 038 gap is noted for separate follow-up |
| Lost evidence of what was submitted | Versioning, no deletion, frozen submitted copies, SHA-256 |
| Duplicate organisations | Issuer is picked from `organizations` or created through `save_organization` with the duplicate check |
| Duplicate tenders | Unique active `(organization, issuer_reference)`; soft warning on a similar title and deadline for the same issuer |
| Conflicting workflows (tender versus opportunity) | T1: the tender owns the procurement process; an optional related opportunity is linked for context only, with no status or value synchronisation |
| Wrong deadlines (time zones) | Kampala local input converted with `+03:00`; `timestamptz` storage; states computed on load; Phase 3's UTC date issue is avoided |
| Silent automatic changes | None: no cron, no automatic status, no automatic records on award, no automatic relationship updates |
| SSRF or terms-of-service issues from URL fetching | URLs are never fetched (§4.1.3) |
| Personal data of issuer contacts | Existing contact rules (consent basis, no secrets in text); nothing exported |
| Modifying Phase 4 functions (T11) | Signatures kept, the full Phase 4 suite re-run, DEV probes for activities re-run (060–062 verify-only must stay 46/46) |
| Storage quota exhaustion | 20 MB cap, final documents only, plan check before rollout |
| `merge_organizations` gap | Tenders stay on the merged source; the organisation page includes merged sources (read-only) as in Phase 4 |

---

## 18. Implementation sequence (after approval)

1. Create the branch `portal/client-acquisition-phase-5` from `5a6f469` (verified again first). Commit this plan as
   its first commit (T22).
2. Migrations, one logical commit (numbers per T20):
   - **M1** `tenders` core: `tenders`, `tender_businesses`, `tender_team`, `tender_history`, constraints, RLS.
   - **M2** assessment, requirements, documents and library: `tender_assessment_items`, `tender_requirements`,
     `tender_documents`, `company_documents`, the `tender-documents` bucket.
   - **M3** functions: all RPCs, the band function, transitions, the `tender` counter.
   - **M4** Phase 4 integration: `activity_links.tender_id` and the replaced activity functions.

   Each has a `down/` file. Down files refuse if data exists unless a confirmation setting is given. The M2 down file
   **does not delete stored objects**; files are reviewed manually. The M4 down file refuses while any tender link
   exists. PGlite tests for all four come with them.
3. Vocabulary, Kampala dates, validation and server actions, including the document actions and their tests.
4. Tender workspace, tender detail page, "Add tender".
5. Requirements, documents and library UI.
6. Activities integration (links, "Plan follow-ups", tender timeline, list columns) and organisation, contact, lead
   and opportunity sections.
7. Navigation and count.
8. Guarded DEV runner for M1–M4: snapshot no older than 6 h, one migration at a time, probes, storage probe.
9. Fixture script (fictional, labelled), real-account RLS script, browser walkthrough with all roles, fixes.
10. Full suite, tsc, build, PDF trace test, final DEV verification (including 057–059 and 060–062 verify-only),
    snapshot comparison.
11. `docs/CLIENT-ACQUISITION-PHASE-5.md` and the final report. Stop for review. No push, merge or deploy.

---

## 19. Decisions (approved 16 Dec 2026: all as recommended)

Every decision below was approved with the **Recommendation** column. The alternatives are kept for the record only.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| **T1** | How tenders relate to leads and opportunities (this **changes Phase 3 decision P10**) | **A tender is its own pursuit with its own lifecycle. It does not create leads or opportunities.** Optional `origin_lead_id` (an existing lead it came from) and optional `related_opportunity_id` (an existing opportunity it is part of, same organisation), for context only: no status or value sync; Phase 7 shows linked pairs once | Follow P10: the bid decision creates a sales lead and one opportunity per business, which then track the pursuit. Rejected as the recommendation because one joint submission would become several opportunities, the 12 sales stages don't fit the issuer's process, and values and statuses would be duplicated and could conflict |
| T2 | Name of the record and page | "Tenders and RFQs", table `tenders`, reference `TND-` | "Supplier opportunities", `procurement_notices`, `PRN-` |
| T3 | Tender types | `rfq`, `rfp`, `itt`, `eoi`, `supplier_registration`, `service_request`, `partnership`, `other` | Fewer types (`partnership` in `other`) |
| T4 | Issuer required | Yes: `organization_id NOT NULL` (created with the duplicate check if new) | Optional issuer, for anonymous notices |
| T5 | Duplicate rule | Unique active (issuer, issuer reference) plus a soft warning on a similar title and deadline | Warning only |
| T6 | Statuses and moves | The 16 statuses and fixed matrix in §9; single steps; no admin-adjustable transitions | An admin-adjustable transition table as in Phase 3 |
| T7 | Rolling supplier registration without a deadline | Allowed only for `supplier_registration` | A deadline always required |
| T8 | Who decides bid/no-bid | Administrator decides; staff recommend; the owner may dismiss at screening | Staff may decide no-bid themselves |
| T9 | Document storage | One private bucket `tender-documents` (with `library/` prefix), 20 MB, PDF/DOCX/XLSX/PPTX/JPEG/PNG, no object policies, signed URLs | Separate library bucket; 10 MB; PDF only |
| T10 | Company document library in Phase 5 | Yes, with versions and expiry | Defer; upload certificates per tender |
| T11 | Extend Phase 4 activity links with `tender_id` (changes Phase 4 objects in a new migration) | Yes, as in §12.1 | Link activities only to the issuer organisation (the tender page could not show its own follow-ups reliably) |
| T12 | Expected cost | Optional, same currency as the bid; margin shown only then | Leave out of Phase 5 |
| T13 | Reminders and notices | Computed states, the explicit "Plan follow-ups" helper and the nav count. **No cron, no email, no new notice table** | A tender notices table for "decision needed" or "approval needed" |
| T14 | Which staff can edit a tender | Owner and team members; any staff member can create and view | Any staff member can edit any tender |
| T15 | Finance access | **None** (this reverses the architecture doc's "read") | Read-only access to awarded tenders' values |
| T16 | Self-approval by an admin who owns the tender | Allowed, recorded and shown as "self-approved" | Refused (needs a second admin) |
| T17 | Outcome reasons | The reason codes in §9.4, with win factors as a multi-select | Free text only |
| T18 | Nav count | Mine with a deadline within 7 days or passed, plus admin decisions and approvals waiting | Deadlines only; 3 or 14 days |
| T19 | Audit every document download | Yes (`audit_logs`) | Uploads, versions and archives only |
| T20 | Migration numbering | Use **063–066**. Update the Phase 4 guard test from "no `063*` file" to "no digest objects or files" (the digest stays unauthorised) | Start at 064 and leave 063 unused (the gap may confuse prefix-order checks) |
| T21 | Organisation relationship on award | Manual prompt only (Phase 3 pattern), never automatic | No prompt |
| T22 | Where this plan is committed | As the first commit of the new Phase 5 branch (left uncommitted until then) | Commit now on the Phase 4 branch (the latest Phase 4 commit would then change) |

### Owner's answers to the open questions (16 Dec 2026): implementation defaults

| # | Question | Answer | Effect on the design |
|---|---|---|---|
| Q1 | Procurement sources | No formal list yet. Manual capture from company and institutional websites, procurement portals and tender notices, direct email invitations and RFQs, referrals and business networks, newspapers and publications, LinkedIn and other social media, existing clients and partners. No scraping, email integration or feeds | The `source` list in §6.1 covers these (`issuer_website`, `procurement_portal`, `email_invitation`, `direct_invitation`, `referral`, `newspaper`, `social_media`, `existing_client`, `partner`, `other`). Labels will read, for example, "Referral or business network" and "LinkedIn or other social media". §4.1.3 exclusions stand |
| Q2 | Bid securities and performance bonds | Not routine in private-sector work. Keep them as configurable checklist items; no dedicated financial fields | Requirement category `security_or_bond` (§6.5); no new columns |
| Q3 | Number of administrators | Possibly only one. Self-approval allowed, recorded and shown; a second administrator never required; audit history kept | T16 as approved; the bid/no-bid decision may also be self-decided, recorded and shown (§8.4) |
| Q4 | Company documents | No inventory yet. Support incorporation or registration, TIN, tax clearance, trading licence, NSSF, VAT registration, company profile, portfolio and previous work, bank reference, insurance and other supporting documents. Issue and expiry dates optional. Flag approaching and passed expiry. Group-wide and per-business documents | `company_documents.doc_type` list in §6.7 (without `ppda_registration`, which can be added if government work grows); both dates optional; expiry states in §11.4; `business` NULL means group-wide. The library starts empty |
| Q5 | Businesses without a relationship with the issuer | Allowed for all four businesses. Never create or change `organization_businesses` automatically. On a win, prompt an administrator to set it up manually | §6.2 and T21 |

No technical or security issue was found in these answers.
