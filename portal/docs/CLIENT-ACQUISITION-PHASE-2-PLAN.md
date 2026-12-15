# Client Acquisition, Phase 2: Lead Qualification (plan for review)

Status: **proposal, not implemented.** Written 15 Dec 2026 on `portal/client-acquisition-phase-1` (HEAD `7e9c8c8`, clean tree, DEV `outuocpsotiozkpyksex` at migration 053).

The current code is authoritative. Where this plan departs from `CLIENT-ACQUISITION-ARCHITECTURE.md`, the reason is given.

---

## 1. What exists today (inspected)

| Area | Current state | Consequence for Phase 2 |
| --- | --- | --- |
| `leads` (003) | Website enquiry inbox: `name`, `email NOT NULL`, `phone`, `service_interest`, `message`, `status` enum `new/contacted/converted/archived`, `source`, `converted_client_id`. RLS: staff select/update/**delete**. | Person-centred, email required, web-only. It cannot hold referrals, tenders or researched prospects, so it is not the qualification record. It stays the intake inbox. |
| Public intake `submit_quote_request()` (039/040) | Atomic: rate limit, idempotency, `leads` row + `bookings` row + `ENQ-`/`SCF-` reference. | **Not touched.** Phase 2 links to the `leads` row afterwards. |
| `bookings` | Has `lead_id`; `metadata.business` is never filled (DEV: 48 bookings, 0 with a business). | Business cannot be inferred from intake. Staff choose it during qualification. |
| `convertLead()` (`lib/actions/bookings.ts`) | "Convert to client" on Enquiries **sends a portal invite immediately**. Staff can do it. | Conflicts with "never create portal accounts for ordinary prospects". See decision D2. |
| Phase 1 | `organizations` (with `lead_source`, `potential_needs`), `organization_businesses`, `organization_contacts`, `find_organization_duplicates()`, SECURITY DEFINER RPCs, `org_assert_staff()`/`org_assert_admin()`, `write_audit_log`, `history` on the org page. | Reused unchanged: linking, duplicate suggestions, contact creation and audit all go through Phase 1 functions. |
| Roles | `is_staff()` = admin + staff. Finance uses an allow-list (`FINANCE_ALLOWED_PREFIXES`), so a new route is blocked for finance without extra work. `canUseBusinessDevelopment` / `canAdministerBusinessDevelopment` exist. | New screens use the same helpers. |
| Action Center (`action_items`) | `source`/`event_type` CHECK lists, `dedupe_key`. | Not used in Phase 2 (follow-up signals are Phase 4). The list shows overdue next actions instead. |
| `document_counters` / `next_document_number()` | Atomic yearly numbering. | Reused for `LD-2026-0001` references. |
| DEV data | 24 enquiries, all `new`, all `marketing_site`, none linked to a booking. | Realistic queue for testing. |

**How enquiries relate to organisations and contacts today:** they don't. An enquiry is a name and email. The only link is `converted_client_id` after an invite.

---

## 2. Core design

### 2.1 One new record: the **sales lead**

A new table `sales_leads` is the unit of qualification: "this organisation may want these services from these Synergy businesses". Every source becomes one:

- **Website enquiry:** created from an Enquiries row with one click; it keeps `enquiry_id` pointing at the original `leads` row, which is never changed or deleted.
- **Referral, direct outreach, social media, tender/RFQ, existing relationship, manual research, event, walk-in:** created by hand from the Lead qualification screen or from an organisation's page.

Why a new table instead of adding columns to `leads`: `leads` requires an email, represents a person, and is written by the public intake RPC. Extending it would either weaken its constraints or force fake emails for tenders.

The architecture doc put qualification on `opportunities` (Phase 3). With no opportunities yet, qualification needs its own record; in Phase 3 a qualified sales lead **becomes** an opportunity (`opportunities.sales_lead_id UNIQUE`), so nothing is entered twice.

### 2.2 No duplicates when processing the same enquiry

- `sales_leads.enquiry_id` is `UNIQUE`. Starting qualification on an enquiry that already has a sales lead returns the existing one (`INSERT … ON CONFLICT DO NOTHING` then select), so double clicks and two staff at once end on the same record.
- Manual creation warns, like Phase 1's organisation check, when the organisation already has an **open** sales lead for an overlapping business. Staff confirm "this is a separate need" or open the existing one.
- Phase 3: one opportunity per sales lead and business, enforced by a unique key.

### 2.3 Organisation and contact are suggested, never merged or auto-linked

On an enquiry-based lead, the screen offers **suggestions** from `find_organization_duplicates()` (email domain, similar name). Staff choose:

1. Link to a suggested organisation, or
2. Search for another one, or
3. Create a new organisation (Phase 1 form, prefilled from the enquiry, with its duplicate check).

Then, optionally, **"Add the enquirer as a contact"** creates an `organization_contacts` row from the enquiry's name/email/phone through the existing `save_organization_contact()` RPC. Nothing is linked or copied without that click. No portal account is created at any point.

`organization_id` may be empty while a lead is **New** or **Under assessment** (the team may not know who it is yet). It is **required to qualify**.

---

## 3. Database changes (all additive, migrations 054–056, each with a down file)

### 054 `sales_leads`

```
sales_leads
  id, reference (LD-YYYY-NNNN, unique)
  title                    short description of the need (required, 3–160)
  source                   website_enquiry | referral | direct_outreach | social_media |
                           procurement_notice (tender/RFQ) | existing_client | research |
                           event | walk_in | other      (Phase 1 vocabulary + direct_outreach)
  source_detail            who referred, which platform, tender number (optional)
  enquiry_id               → leads(id) UNIQUE NULL, ON DELETE RESTRICT
  organization_id          → organizations NULL (required for qualified)
  contact_id               → organization_contacts NULL (must belong to the organisation)
  owner_id                 → profiles (admin/staff only) NULL
  status                   new | assessing | awaiting_info | qualified | on_hold | disqualified
  status_reason            required for on_hold and disqualified (list below)
  status_note              free text explanation
  needs                    the business problem, in their words or ours
  budget_status            unknown | not_disclosed | estimated | confirmed
  budget_min, budget_max, currency (UGX | USD)      only when estimated/confirmed
  timeline                 unknown | immediate | within_3_months | 3_to_6_months |
                           6_to_12_months | over_12_months | no_fixed_date
  decision_date            optional date
  decision_status          unknown | not_identified | identified | engaged | confirmed
  decision_maker_contact_id → organization_contacts NULL (same organisation)
  fit_need, fit_service, fit_budget, fit_timing, fit_access, fit_value
                           each: unknown | strong | partial | weak
  fit_notes                evidence for the ratings
  fit_band (generated)     see section 5
  fit_override             strong | possible | weak  NULL
  fit_override_reason      required when fit_override is set
  next_action              text, next_action_on date
  notes                    qualification notes
  info_origin              staff | enquiry_form | external_source | ai_suggested
  verified_at, verified_by NULL until a person confirms externally sourced information
  qualified_at, qualified_by, created_by, created_at, updated_at, archived_at
```

```
sales_lead_businesses    (sales_lead_id, business → business_units, services text,
                          is_primary boolean; one primary per lead, unique (lead, business))
sales_lead_status_changes  append-only: from, to, reason, note, actor, at
```

Reason list for **On hold**: `timing`, `budget_pending`, `awaiting_decision`, `capacity`, `other`.
For **Disqualified**: `no_need`, `no_budget`, `not_a_fit`, `outside_service_area`, `unresponsive`, `duplicate`, `chose_competitor`, `spam`, `other`.

Integrity, in the database:

- every text field length-limited and checked with `check_no_secrets_in_text()`, like Phase 1;
- trigger: `contact_id` and `decision_maker_contact_id` belong to `organization_id`;
- trigger: `owner_id` is an admin or staff profile;
- `budget_min ≤ budget_max`; amounts only when `budget_status` is estimated/confirmed;
- the **qualified gate** (section 4.2) as a CHECK, so it cannot be bypassed;
- `sales_lead_status_changes` rejects UPDATE/DELETE by trigger.

RLS: `SELECT` for `is_staff()` only. **No INSERT/UPDATE/DELETE grants** to `authenticated`: all writes go through RPCs. Finance and clients see nothing.

### 055 RPCs (SECURITY DEFINER, `org_assert_staff()` first, `write_audit_log` on every change)

| RPC | Who | Purpose |
| --- | --- | --- |
| `start_sales_lead_from_enquiry(p_enquiry)` | staff | Idempotent. Creates or returns the lead for that enquiry; sets the enquiry's status to `contacted` if it was `new`. Copies nothing personal into the lead except the title from `service_interest`/message. |
| `save_sales_lead(p_id, p jsonb, p_confirm_duplicate)` | staff | Create/update the descriptive fields; `possible_duplicate` error with the open leads, like Phase 1. |
| `set_sales_lead_businesses(p_id, p jsonb)` | staff | Replace the business/services rows; exactly one primary. |
| `set_sales_lead_status(p_id, p_status, p_reason, p_note)` | staff | The only way to change status; enforces gates and transitions; writes history. |
| `set_sales_lead_fit(p_id, p jsonb)` | staff | Ratings, evidence, override with reason. |
| `verify_sales_lead_info(p_id)` | staff | Marks externally/AI-sourced information as checked by a person. |
| `archive_sales_lead(p_id, p_archive)` | **admin** | Hide test or junk records; never deletes. |
| `link_sales_lead_organization(p_id, p_org, p_add_enquirer_as_contact)` | staff | Links the organisation (Phase 1 dup rules apply when creating), optional contact from the enquiry. |

### 056 Small tightenings

- Drop the staff **DELETE** policy on `leads` (no screen deletes enquiries; the client-deletion flow only clears `converted_client_id`). Enforces "never delete enquiries". Reversible in the down file.
- Make `convertLead` admin-only at the action level (see D2). No schema change.

**Not touched:** `submit_quote_request`, `quote_*` tables, bookings, projects, agreements, invoices and all finance tables, profiles, Phase 1 tables (apart from foreign keys pointing at them).

---

## 4. Qualification workflow

### 4.1 Statuses

| Status | Meaning | Can be set from |
| --- | --- | --- |
| **New** | Created, nobody has looked yet. Set only on creation. | — |
| **Under assessment** | Someone is working on it. | any status except New-only |
| **Awaiting information** | Blocked on the prospect or on research. Requires a next action. | any |
| **Qualified** | Worth pursuing. Passes the gate below. | any |
| **On hold** | Real but not now. Reason required, next action date recommended. | any |
| **Disqualified** | Not pursuing. Reason required. Can be reopened to Under assessment with a note. | any |

Nothing returns to **New**. Qualification never marks anything won and never creates a client account. **Qualified** is the entry ticket to the Phase 3 pipeline.

### 4.2 Required versus not yet known

To **save** a lead: title and source (plus the enquiry link for website enquiries). Everything else may be empty.

To mark **Qualified**:
- organisation linked;
- at least one business, with a primary;
- needs described;
- owner set;
- next action and date set;
- `fit_need` and `fit_service` assessed (not `unknown`);
- externally or AI-sourced information verified.

Budget, timeline and decision-maker **may stay `unknown`**. "Unknown" is an explicit answer, not a blank. The screen shows these as "Not yet known" rather than as missing, and the fit summary counts them separately.

To mark **On hold / Disqualified**: reason; **Awaiting information**: next action.

### 4.3 Staff flow

1. **Enquiries** shows a new **Qualify** action. It opens (or reopens) the sales lead.
2. **Lead qualification → detail page**, top to bottom:
   - Organisation and contact (with suggestions);
   - Businesses and services;
   - Needs;
   - Budget, timing and decision;
   - Fit assessment;
   - Next action;
   - Notes;
   - History.
   Each section is edited in a dialog, as in Phase 1.
3. A **Change status** control with the gate explained inline ("To qualify, still needed: organisation, next action").

---

## 5. Scoring: recommend a structured fit assessment, no numeric score

Recommendation for this phase: **six criteria, each rated Strong / Partial / Weak / Unknown, plus a rule-based fit band.** No points, no weights, no AI.

| Criterion | Question staff answer |
| --- | --- |
| Need | Is there a clear problem we can solve? |
| Service fit | Do we offer what they need, in one of the four businesses? |
| Budget | Can they afford it at our prices? |
| Timing | Will they decide within a useful time? |
| Access | Can we reach the person who decides? |
| Value | Is it worth our effort (size, repeat work, reference value)? |

**Fit band** (computed by one IMMUTABLE SQL function, mirrored in TypeScript for the explanation, with a parity test):

- **Weak fit:** Need or Service fit is Weak, or three or more criteria are Weak.
- **Not enough information:** fewer than three criteria assessed.
- **Strong fit:** four or more Strong and none Weak.
- **Possible fit:** everything else.

The screen always shows why, for example "Strong fit: 4 strong (need, service, budget, access), 2 not yet known". Unknown is never counted against the prospect. Staff can override the band with a required reason; the original band stays visible and the override is in the history.

Why not a numeric score now: with no closed deals there is no data to set weights against, so any number would look precise without being so. The architecture's `qualification_criteria` table with admin-set weights is **deferred** until Phase 3 has produced won/lost outcomes. The six fixed columns can then be mapped onto weighted criteria without losing history.

---

## 6. Screens and navigation

| Where | Change |
| --- | --- |
| Nav, Business development group | Add **Lead qualification** (`/admin/qualification`), admin and staff. Finance is blocked by its allow-list; clients by `adminRouteRedirect`. |
| `/admin/qualification` | Status tabs with counts (New, Under assessment, Awaiting info, Qualified, On hold, Disqualified). Filters: business, owner (Mine / all / unassigned), source, fit band, "next action overdue". Search on reference, title, organisation, contact. Table columns: Lead, Organisation · contact, Businesses, Fit, Next action (date in orange when overdue), Owner, Status. **New lead** button. |
| `/admin/qualification/[id]` | The detail page described in 4.3, in the Phase 1 section style (sharp edges, `.ux-row` lists, dialogs). |
| `/admin/leads` (Enquiries) | **Qualify** action and an "In qualification: LD-2026-0004" link once started. "Convert to client" changes per D2. |
| `/admin/organisations/[id]` | New **Leads** section listing the organisation's sales leads with status and next action, plus **New lead** prefilled with the organisation. |
| Admin dashboard | No new cards in Phase 2 (dashboards are Phase 7). |

---

## 7. Server actions and permissions

- `lib/actions/sales-leads.ts`, one action per RPC. Each does `requireStaff` + `canUseBusinessDevelopment`, validates with `lib/sales-leads/validate.ts`, calls the RPC, revalidates, and uses the same `safeError` logging.
- `lib/sales-leads/{vocab,fit,validate}.ts`.
- `roles.ts`: add `/admin/qualification` to the business development prefixes. Admin-only: archive.
- Staff get the full workflow across all four businesses; they do **not** get archive, organisation merge or client-account linking.

---

## 8. Tests and migration strategy

**PGlite DB tests** (`sales-leads-db.test.mjs`):
- RLS: finance and client get nothing and all RPCs refuse with 42501;
- staff full workflow; admin-only archive;
- idempotent enquiry start: twice gives one lead, and the `leads` row is unchanged apart from `new → contacted`;
- qualified gate, each missing item;
- reasons required;
- history append-only;
- contact must belong to the organisation;
- fit band truth table;
- duplicate warning;
- no `auth.users` or `profiles` rows created;
- `leads` cannot be deleted by staff after 056;
- down migrations restore the previous state.

Also:
- **Unit:** `fit.ts` (parity with the SQL function), `validate.ts`, vocab.
- **Actions** (stubbed Supabase): permission refusals, error mapping.
- **Existing guards:** `workspace-nav`, `roles`, `ui-guards`, plus the full `npm test`, `tsc` and `next build`.

**DEV rollout**, same as 051–053:
1. Read-only snapshot.
2. `scripts/apply-migrations-054-056.mjs`: guard → preflight (053 present, 054 absent) → per-file transaction with marker checks and existing-table fingerprints → role probes → report. Plus a `--verify-only` mode.
3. Browser walkthrough per role, with screenshots.

---

## 9. Increments after approval

1. Migrations 054–056, down files, PGlite tests.
2. Vocab, fit and validation libraries, actions, unit/action tests.
3. Lead qualification list, detail and dialogs; nav and roles.
4. Enquiries **Qualify** action and organisation **Leads** section; D2 change.
5. DEV snapshot, apply, verify, role walkthrough, screenshots, docs (`CLIENT-ACQUISITION-PHASE-2.md`), commit.

Each increment is committed separately on this branch. Nothing is pushed.

---

## 10. Risks and dependencies

1. **`convertLead` immediate invite** stays a way to create portal accounts for prospects until D2 is applied.
2. **Phase 3 shape.** Opportunities have one business each. A lead with three businesses becomes up to three opportunities. The `sales_lead_businesses` rows make that split explicit.
3. **Enquiry personal data.** Copied into a contact only on an explicit click; the original enquiry stays as received.
4. **Dropping the `leads` DELETE policy** changes existing behaviour (only by removing an unused permission). It can be left out if you prefer (D3).
5. **Business vocabulary.** Services are free text per business in this phase. A service catalogue per business would be a separate decision.
6. **The branch is getting long:** Phase 1 is not merged. Phase 2 builds on it in the same branch as instructed, so review and merge will cover both.
7. **DEV only.** Production still lacks 026–053. Any production rollout is a separate, approved exercise.

---

## 11. Decisions needed

- **D1. Scoring:** structured fit assessment with rule-based band and override (recommended), or a weighted numeric score now?
- **D2. "Convert to client" on Enquiries:** remove it from Enquiries and make `convertLead` admin-only (recommended; real clients are invited from Client accounts), keep it as is, or keep it but allow it only for Qualified leads?
- **D3. Remove staff DELETE on `leads`:** yes (recommended) or leave as is?
- **D4. Archive sales leads:** admin-only (recommended) or staff too?
