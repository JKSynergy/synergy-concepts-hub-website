# Client Acquisition, Phase 3: Sales Pipeline (plan for review)

**Status (15 Dec 2026):** approved (decisions P1–P14) and implemented on DEV only. See
`CLIENT-ACQUISITION-PHASE-3.md` for what was built, the test results and the known limitations. Not pushed, merged or
deployed. The text below is the plan as approved and has not been updated to match the implementation.

*Original status at planning time:* plan only. Branch `portal/client-acquisition-phase-1` at `f09ec24`; DEV at
migration 056 (`apply-migrations-054-056.mjs --verify-only` PASS 28/28).

---

## 1. Current architecture findings

Checked against the code and the live DEV schema (read-only), not only against the earlier documents.

### 1.1 What Phase 3 builds on

| Area | Current state | Use in Phase 3 |
|---|---|---|
| `sales_leads` | Unit of qualification. Statuses: new, assessing, awaiting_info, qualified, on_hold, disqualified. Has organisation, contact, owner, needs, budget (status, min, max, UGX/USD), timeline, decision date, the six-criterion fit, next action, notes, archive. | Every opportunity comes from a qualified lead. |
| `sales_lead_businesses` | One row per Synergy business, with services text and **exactly one primary**. | Proposes one opportunity per business at conversion. |
| `sales_lead_history` | Append-only (triggers reject UPDATE, DELETE and TRUNCATE), written by an AFTER trigger. | Same pattern for opportunity history. **Note:** the Phase 2 plan called it `sales_lead_status_changes`; the implemented table is `sales_lead_history`. |
| `organizations`, `organization_contacts` | Prospects and clients. The guard trigger checks that contacts belong to the organisation. | The opportunity's organisation and primary contact. |
| `organization_businesses` | Relationship per business: prospect, active_client, former_client, partner, not_a_fit. Set by `set_organization_business`. | When an opportunity is won, offer this update. Never automatic. |
| `business_units` | Four codes: concepts_hub, capture_films, creative_hub, academy. | `opportunities.business` FK. |
| `next_document_number(kind, prefix)` | Per-year counter (`document_counters(kind, year, last_number)`). | `OPP-YYYY-NNNN` with kind `opportunity`. |
| `write_audit_log`, `org_assert_staff()`, `org_assert_admin()`, `check_no_secrets_in_text` | Shared helpers. Asserts raise 42501. | Reused unchanged. |
| Route policy (`lib/security/roles.ts`) | Finance uses an allow-list, so new `/admin/*` routes are blocked for finance automatically. Staff use a block-list. | `/admin/pipeline` needs no finance change. Staff are allowed by default. |
| `requireBusinessDevelopment()` | Page guard for admin and staff. | Reused. |
| Guarded DEV runner and snapshot | `apply-migrations-054-056.mjs`, `phase2c-dev-snapshot.mjs`. | Template for the 057–059 runner. |

### 1.2 What does not exist, or does not fit yet

- **No opportunities, stage history or pipeline.**
- **No exchange-rate table.** The only stored rate is `quote_catalogs/quote_requests.ugx_per_usd`, a Capture Films catalogue setting.
  - It is frozen on each quote by an immutability trigger.
  - It is a pricing input, not a reporting rate, so the pipeline must not reuse it.
- **`tasks.client_id` is NOT NULL** (017) and refers to client accounts.
  - A sales follow-up for a prospect therefore cannot be a task without changing `tasks`. That change is Phase 4.
- **`action_items.source`** is a CHECK list of provider sources. Pipeline signals in the Action Center are also Phase 4.
- **Delivery records hang off client accounts:** `projects`, `service_agreements`, `invoices` and `bookings` all use `client_id → profiles`.
  - A won prospect usually has no client account yet.
  - So linking won opportunities to projects or agreements (Phase 6) needs a deliberate step. Phase 3 must not create accounts or records.

### 1.3 Departures from the original architecture, with reasons

| Original architecture (C.3, E) | This plan | Why |
|---|---|---|
| 12 stages starting `new_prospect, researching, qualified, contacted, meeting_scheduled, needs_assessment, …, dormant` | 12 stages that start **after** qualification (§3). | Phase 2 moved prospecting and qualification into `sales_leads`. Repeating them as pipeline stages would make two places to say "qualified". |
| `opportunities.sales_lead_id UNIQUE` (Phase 2 doc) | `UNIQUE (sales_lead_id, business)`. | One lead can produce up to four opportunities, one per business, as the Phase 3 brief requires. |
| `opportunity_scores` and weighted `qualification_criteria` | Not built. The opportunity shows the lead's fit assessment. | D1 in Phase 2 rejected numeric weights. The fit assessment stays on the lead. |
| `probability` column and weighted forecast | No probability, no weighted value in Phase 3 (decision P8). | A probability per stage is an arbitrary weight. Unweighted totals by stage answer the same questions honestly. |
| `kind` (`prospect` / `procurement`) | Not needed. Procurement notices (Phase 5) become sales leads first. | Keeps one path into the pipeline (decision P10). |
| `opportunity_stage_changes` | `opportunity_history` with event types (stage, value, owner, close date, reopen). | Same pattern as `sales_lead_history`. One timeline covers every commercial change, not only stage moves. |
| `convert_opportunity_to_client` RPC | Not in Phase 3. | It creates accounts and delivery records; that is Phase 6 and needs its own approval. |
| `dormant` stage | `closed` ("Closed without decision", with a reason). | A pursuit that stops without a win or a loss needs a clear terminal outcome. "Dormant" is ambiguous and invites forgotten opportunities. |

---

## 2. Recommended opportunity data model

### 2.1 Tables (migration 057)

```
sales_leads (Phase 2) ──1:*── opportunities ──1:*── opportunity_history        (append-only)
                                    │       ──*:*── opportunity_collaborators  (profiles; decision P6)
                                    ├── organization_id → organizations
                                    ├── contact_id      → organization_contacts
                                    ├── business        → business_units
                                    └── stage           → opportunity_stages   (fixed 12, read-only)
                                                           opportunity_stage_transitions (admin-managed, §4)
```

**`opportunities`**

| Column | Notes |
|---|---|
| `id`, `reference` | `OPP-YYYY-NNNN`, CHECK format, unique. |
| `sales_lead_id` | NOT NULL → `sales_leads`, ON DELETE RESTRICT. Fixed after creation. |
| `business` | NOT NULL → `business_units`. Fixed after creation. `UNIQUE (sales_lead_id, business)` prevents duplicates. |
| `organization_id` | NOT NULL, copied from the lead. Fixed, and must equal the lead's organisation (trigger). |
| `contact_id` | Primary contact. Optional. Must belong to the organisation (guard trigger, as on leads). |
| `title` | 3–160 characters. Defaults to the lead title plus the business, e.g. "Lodge reopening: Capture Films". |
| `description` | Up to 4000 characters. Defaults to the lead's services text for this business and the lead's needs. |
| `owner_id` | One accountable owner, an active admin or staff member (guard trigger). NULL = unassigned. |
| `stage` | → `opportunity_stages.code`. Default `opened`. |
| `outcome` | Generated from the stage: `open`, `won`, `lost` or `closed`. Never set by hand, so it can never disagree with the stage. |
| `outcome_reason`, `outcome_note` | Required for won, lost and closed; the reason comes from that outcome's own list (§4.4). NULL while open. |
| `value_status` | `unknown`, `estimated`, `confirmed`. |
| `estimated_value`, `confirmed_value` | numeric(14,2), ≥ 0. `estimated_value` is required when the status is estimated. `confirmed_value` is required when confirmed or won. |
| `currency` | `UGX` or `USD`. Required whenever there is an amount. Changing it is a recorded value revision. |
| `expected_close_on` | Optional while open. Required from `proposal_submitted` onwards (decision P3). |
| `actual_close_on` | Set when won, lost or closed (defaults to today and cannot be in the future). Cleared on reopen. |
| `next_action`, `next_action_on` | Required for every open stage except `opened`. Not required once closed. |
| `notes` | Up to 8000 characters. |
| `closed_at`, `closed_by`, `created_by`, `updated_by`, `created_at`, `updated_at` | Timestamps and actors. |

**Constraints (database, not only the screens):**

- Reference format.
- Value rules (status ↔ amounts ↔ currency).
- Outcome reason present exactly when closed.
- Won requires a confirmed value and an actual close date.
- Open stages after `opened` require a next action and date.
- `expected_close_on` from `proposal_submitted` onwards.
- `check_no_secrets_in_text` on free text.

**`opportunity_history`** (append-only, written by an AFTER trigger plus RPC context):

- `event`: created, stage_changed, value_changed, owner_changed, close_date_changed, reopened, collaborators_changed.
- `from_stage`, `to_stage`, `reason`, `note`.
- The value before and after: `value_status`, amount and currency.
- `from_owner`, `to_owner`, `from_date`, `to_date`.
- `actor_id`, `created_at`.

UPDATE, DELETE and TRUNCATE are rejected by trigger, the same as `sales_lead_history`.

**`opportunity_stages`:** `code`, `position`, `label`, `description`, `is_terminal`, `outcome`.

- Seeded with the 12 stages.
- INSERT, DELETE and changes to `code`, `position` or `outcome` are rejected by trigger, so no new stages can be created.
- Labels and descriptions are also fixed in Phase 3.

**`opportunity_stage_transitions`:** `(from_stage, to_stage)` primary key, `allowed`, `note_required`, `updated_by`, `updated_at`.

- Seeded with the default matrix in §4. An administrator can change `allowed` and `note_required`, with audit, only for the moves listed as adjustable.

**`opportunity_collaborators`** (decision P6): `(opportunity_id, profile_id)`, `added_by`, `added_at`.

- Collaborators get no extra permissions. Staff can already work on every opportunity.
- The table exists so people can filter for "opportunities I'm involved in" and see who else is working on one.

RLS: SELECT `is_staff()` (admin and staff) on all five tables. INSERT, UPDATE, DELETE and TRUNCATE are revoked from `authenticated` and `anon`. All writes go through SECURITY DEFINER RPCs (§11).

### 2.2 What is inherited from the lead and what is the opportunity's own

| Information | At conversion | Afterwards |
|---|---|---|
| Organisation, source lead, business | Copied | **Fixed.** The organisation always matches the lead. |
| Lead source, enquiry, fit assessment, decision status | Not copied | Shown live from the lead (one source of truth). |
| Title, description | Prefilled from the lead title, the business's services text and the needs | The opportunity's own. |
| Primary contact | Prefilled from the lead's contact | The opportunity's own. |
| Owner | Prefilled from the lead's owner | The opportunity's own, with history. |
| Value | Prefilled **only** when exactly one business is selected and the lead has an estimated or confirmed budget (taken as an estimate, in the lead's currency). Otherwise unknown. | The opportunity's own, with history. A lead budget is never divided between businesses by guesswork. |
| Expected close | Prefilled from the lead's decision date | The opportunity's own. |
| Next action and date | Prefilled from the lead | The opportunity's own. |
| Notes | Empty | The opportunity's own. |

Editing a lead later never changes its opportunities, and editing an opportunity never changes its lead.

---

## 3. The 12 stages

The first nine stages are open, in order; the last three are terminal outcomes.

| # | Code | Label | Meaning | Entry criteria | Exit criteria |
|---|---|---|---|---|---|
| 1 | `opened` | Opened | Created from a qualified lead; not yet worked. | Created by conversion only. | An owner has started discovery. |
| 2 | `discovery` | Discovery | Meetings and conversations to understand the situation, people and constraints. | An owner, a next action and a date. | The need is understood well enough to confirm it with them. |
| 3 | `needs_confirmed` | Needs confirmed | The prospect has agreed what they need, the scope and rough timing. | A description of the need (validated: description present). | We know enough to shape a solution. |
| 4 | `solution` | Solution development | Shaping the approach, team and rough cost internally. | — | Ready to write the proposal. |
| 5 | `proposal_preparation` | Proposal preparation | Writing the proposal or quotation (in Phase 3 outside the system; Phase 6 adds documents). | — | The proposal is sent. |
| 6 | `proposal_submitted` | Proposal submitted | The proposal is with the prospect. | An estimated or confirmed value, and an expected close date. | They have responded, or follow-up is needed. |
| 7 | `follow_up` | Follow-up | Chasing a response, answering questions, clarifying the proposal. | Same as 6. | They are ready to discuss terms, or to decide. |
| 8 | `negotiation` | Negotiation | Agreeing price, scope or terms. | Same as 6. | Terms are agreed and awaiting their decision. |
| 9 | `decision_pending` | Decision pending | Everything is with the prospect for a decision. | Same as 6. | Won, lost or closed. |
| 10 | `won` | Won | They accepted. **Terminal.** | A confirmed value and currency, an actual close date, a win reason. | Only by administrator reopen (§4.5). |
| 11 | `lost` | Lost | They chose not to proceed with us. **Terminal.** | A loss reason (and an optional note). The last estimate is kept as the lost value. | Only by administrator reopen. |
| 12 | `closed` | Closed without decision | We stopped pursuing it, or it ended without a decision. Examples: withdrawn by Synergy, cancelled by the prospect, no response after follow-up, created in error, duplicate. **Terminal.** | A closing reason. | Only by administrator reopen. |

Won, Lost and Closed are distinct so reports can tell "we lost to a competitor" apart from "it never happened".

---

## 4. Stage transition rules

### 4.1 Fixed rules (in the database; administrators cannot change them)

1. There are exactly 12 stages, and none can be added, removed or renumbered.
2. `opened` is only ever entered at creation. Nothing can move back into it.
3. Moving out of a terminal stage is only possible through `reopen_opportunity` (administrator, reason required).
4. Each stage's entry criteria (§3) are checked by `set_opportunity_stage` and backed by table constraints. If a criterion is missing, the move is refused with a list of what's missing, the same way Phase 2 refuses to qualify (`not_ready_for_stage`, DETAIL = comma-separated gaps).
5. Moving to the same stage is refused.
6. Every move writes one `opportunity_history` row and one audit-log entry, in the same transaction.

### 4.2 Default matrix (seeded; adjustable rows marked)

| From | Allowed to | Adjustable by an administrator |
|---|---|---|
| Any open stage | Any **later** open stage (stages can be skipped, e.g. a small job going straight from Discovery to Proposal submitted) | Yes: can be disabled per pair, or set to require a note |
| Any open stage after `opened` | Any **earlier** open stage except `opened`, **note required** | Yes (the note requirement cannot be turned off) |
| `proposal_submitted`, `follow_up`, `negotiation`, `decision_pending` | `won` | Yes: can be widened to earlier stages for small direct sales, but never to `opened` |
| Any open stage | `lost`, `closed` | No: you can always end a pursuit |
| `won`, `lost`, `closed` | — (reopen only) | No |

An administrator screen (`/admin/pipeline/stages`) lists the adjustable pairs with their switches. Each change is
audited (`opportunity.transition_changed`). It cannot add stages, edit fixed rules or allow moves into `opened`. This
is decision P2; the fallback is a fixed matrix with no screen.

### 4.3 How a move works

The board's Move control, the detail page's Change stage dialog and (if approved later) drag-and-drop all call the same
server action, which calls `set_opportunity_stage(id, to_stage, reason, note, payload)`. The RPC:

1. checks the role;
2. locks the row;
3. checks the transition matrix and the fixed rules;
4. checks the entry criteria;
5. applies the outcome fields for won, lost or closed;
6. writes the history and audit rows.

The screen only offers the moves allowed from the current stage, but the database decides.

### 4.4 Outcome reasons (fixed lists)

- **Won:**
  - price
  - quality or portfolio
  - relationship
  - referral or reputation
  - speed or availability
  - scope fit
  - other
- **Lost:**
  - chose a competitor
  - price
  - no budget
  - timing
  - scope changed
  - did it in-house
  - unresponsive
  - other
- **Closed without decision:**
  - withdrawn by Synergy
  - cancelled by the prospect
  - no response
  - created in error
  - duplicate
  - other

Every list's "other" needs a note.

### 4.5 Reopening (decision P4)

- **Who and how:** administrator only. `reopen_opportunity(id, to_stage, reason)` takes a reason (at least 10 characters) and a target open stage, which defaults to the stage before closing and can never be `opened`.
- **What changes:** the outcome fields and actual close date are cleared. The history keeps the closing record and the reopen event. The won value stays in the history.
- **Won opportunities:** reopening is allowed only while nothing else refers to the opportunity. In Phase 3 nothing does. From Phase 6, the check will cover linked projects, agreements and quotations.

### 4.6 Lead after conversion (decision P9)

Once a lead has any opportunity, migration 059 adds two database rules:

- the lead must stay **qualified**;
- a business that already has an opportunity can't be removed from the lead.

This stops a lead being disqualified while it has live opportunities. The lead page shows "Opportunities: 3 (2 open, 1 won)" and links to each. This changes Phase 2 behaviour slightly, so it needs approval.

---

## 5. Opportunity conversion workflow

**Where:** a "Create opportunities" action on a **qualified**, not archived lead (lead page), shown to admin and staff.

**Step 1, review (read-only RPC `preview_opportunities_from_lead`):** one row per business on the lead. Each row shows:

- the business (primary first);
- a prefilled title, description, owner, value (§2.2), currency, expected close, next action and date;
- whether an opportunity **already exists** for that business. If it does, the row is disabled, with a link to the existing opportunity.

**Step 2, choose and adjust:** tick the businesses to open now. All are ticked except those that already exist. The prefilled fields can be edited per row. Nothing has to be re-entered.

**Step 3, confirm:** `create_opportunities_from_lead(lead_id, rows jsonb)`, in one transaction:

1. Locks the lead row, so two people confirming at once can't create duplicates.
2. Re-checks that the lead is qualified, not archived, and has an organisation, and that each business is on the lead.
3. Inserts one opportunity per row. `UNIQUE (sales_lead_id, business)` is the final guard: a second click or a concurrent session gets "already exists" for that business and creates nothing.
4. Writes history (`created`) and one audit entry per opportunity, plus a `sales_lead.converted` audit entry on the lead.
5. Returns the new references. The screen then opens the pipeline filtered to these opportunities, or the single opportunity if there is only one.

Opening more businesses later works the same way: the action stays available while any business on the lead has no
opportunity. To pursue a business that isn't on the lead, add it to the lead first (Phase 2's businesses dialog); this
keeps the lead the single record of what the prospect needs.

Conversion never contacts anyone, creates accounts, or touches bookings, projects, agreements, quotations or finance.

---

## 6. Ownership and collaboration

- **One accountable owner** (`owner_id`), shown everywhere. Unassigned opportunities are listed under "Owner: not assigned" and counted on the pipeline page.
- **Assigning (decision P5):**
  - Staff can set the owner when an opportunity is **unassigned**, including taking it themselves.
  - **Reassigning** from one person to another is administrator-only (`assign_opportunity_owner`).
  - Every change writes `owner_changed` history (from, to, actor, note) and an audit entry.
  - The owner must be an active admin or staff member (guard trigger). Finance and clients can never be owners.
- **Collaborators (decision P6):** optional named colleagues, added and removed by admin or staff, recorded in history. They have no extra permissions and are never a second owner.
- **Filtering:** owner (all / mine / not assigned / a named person), "involving me" (owner or collaborator), and business. All four businesses are visible to all staff, as in Phases 1–2.

---

## 7. Commercial value and forecasting

### 7.1 Value on each opportunity

| State | Stored | Shown as |
|---|---|---|
| Unknown | `value_status = unknown`, no amount | "Not yet known". Excluded from sums and counted separately ("3 with no value"). |
| Estimated | `estimated_value` + currency | "UGX 12,000,000 (estimate)" |
| Confirmed | `confirmed_value` + currency (the estimate is kept) | "UGX 11,500,000 (agreed)" |
| Won | Confirmed value at the time of winning | Won value |
| Lost / closed | The last estimate or confirmed value is kept | Lost value (lost only); closed values are excluded from value totals |

Every change of status, amount or currency writes `value_changed` history (old and new, with a note). The value
history is therefore complete without a separate revisions table. Amounts are numeric(14,2) and non-negative, and the
currency is UGX or USD.

### 7.2 Totals in Phase 3 (decision P7)

Each total is shown **separately per currency** and never converted:

- **Open pipeline:** the sum of the current value (confirmed if present, otherwise estimated) over open opportunities, grouped by currency, with stage and business breakdowns.
- **Late-stage pipeline:** the same, for `proposal_submitted` onwards. It is useful and needs no weights.
- **Won value:** confirmed values of won opportunities, by currency, filtered by `actual_close_on` period.
- **Lost value:** the last value of lost opportunities, by currency.
- **Weighted pipeline: not in Phase 3** (decision P8). Weighting would need a probability per stage, which is an invented number.

All pipeline figures are labelled **"estimates, not revenue"**. Revenue continues to come only from invoices and payments.

### 7.3 Consolidated totals across currencies (deferred, proposed for Phase 7)

If one combined figure is wanted later:

- Add an `exchange_rates` table: `rate_date`, `from_currency`, `to_currency`, `rate`, `source` (free text, e.g. "Bank of Uganda mid-rate"), `entered_by`.
  - Rows are entered by an administrator and append-only.
  - There is no automatic feed and no hard-coded rate.
- Reports would convert with the rate in effect on a stated date and show that date and its source.
- Won opportunities could store the rate on their close date so history doesn't change when rates change.
- Not built in Phase 3.

---

## 8. Screens and navigation

**Navigation:** Business development gains **Sales pipeline** (`/admin/pipeline`) after Lead qualification. It is for admin and staff. Finance is blocked automatically by its allow-list; clients are blocked by the admin layout.

### A. Pipeline list (`/admin/pipeline`, default view)

- **Outcome tabs with counts:** Open, Won, Lost, Closed, All.
- **Totals strip** (per currency, labelled as estimates): open pipeline, late-stage pipeline, and how many opportunities have no value.
  - It's a single line of figures, not dashboard cards.
- **Table columns:**
  - reference and title;
  - organisation and contact;
  - business (the same short business label as the lead screens);
  - owner;
  - stage;
  - value and currency (marked as estimate or agreed);
  - expected close (late in orange);
  - next action and date (overdue in orange);
  - outcome.
- **Filters:**
  - search (reference, title, organisation, contact);
  - business;
  - stage;
  - owner (all / mine / involving me / not assigned / person);
  - currency;
  - expected close (this month, next month, this quarter, overdue, not set);
  - overdue next action.
- Filters are kept in the URL, so business workspaces can deep-link (e.g. `/admin/pipeline?business=capture_films`).
- **Responsive behaviour:** on small screens the table becomes stacked rows (`ux-table--stack`), the same as the lead list.

### B. Pipeline board (`/admin/pipeline/board`)

- **Layout:** nine columns for the open stages, each headed by its count and per-currency total. Won, Lost and Closed are summary links, not columns.
- **Cards** are plain bordered rows with sharp corners: reference, title, organisation, business, owner initials, value, and next-action date (overdue in orange).
- **Mobile:** the board becomes a stage selector with one column at a time.
- **Moving cards:** each card has a **Move** control that opens the same Change stage dialog (reason, note, won/lost fields). There's **no drag-and-drop in Phase 3** (decision P11). If added later, it must call the same action and open the dialog whenever a stage needs input.

### C. Opportunity page (`/admin/pipeline/[id]`)

Laid out the same way as the lead page:

- **Header:** reference, title, stage and outcome marks, the Change stage action, and admin Reopen.
- **Next action band**, as on the lead page.
- **Missing for the next stage:** a notice when the next stage's entry criteria aren't met.
- **Main sections:**
  - organisation and primary contact;
  - source lead (reference, status, fit band, link) and the original enquiry, if any;
  - business;
  - commercial value, with an edit dialog that always asks for a note on revisions;
  - expected and actual close;
  - owner and collaborators (reassignment is admin-only);
  - outcome (reason and note, when closed);
  - notes;
  - **history:** stage, value, owner and close-date changes, newest first.
- **Won:** an "Update the organisation's relationship" prompt (§9). It's only a link to an existing action, never automatic.

### D. Lead conversion

- On the lead page:
  - a **Create opportunities** button on qualified leads;
  - an **Opportunities** section listing the lead's opportunities.
- The review dialog is described in §5.

### E. Other places

- **Organisation page:** an **Opportunities** section (open first: stage, value, owner, next action) below Leads.
- **Lead list:** a "Converted" marker on qualified leads that have opportunities.
- **Admin only:** `/admin/pipeline/stages`, the transition switches (§4.2).

Visual rules as in Phases 1–2: sharp corners, the existing `ux-*` kit, restrained tables, sentence-case labels, no
charts or dashboard cards (Phase 7).

---

## 9. Integration with existing modules

| Module | Phase 3 | Later |
|---|---|---|
| Sales leads | Conversion; lead shows its opportunities; lead locked to qualified (P9). | — |
| Organisations and contacts | Opportunities section; contact must belong to the organisation. After a win, an optional prompt to set the business relationship to `active_client` via the existing `set_organization_business` (a person clicks; never automatic) (P12). | — |
| Enquiries | Nothing new. The enquiry → lead → opportunity chain is shown on the opportunity page. | — |
| Tasks | **None.** `tasks.client_id` is NOT NULL and refers to client accounts. The opportunity's next action and date cover Phase 3. | Phase 4: nullable `client_id` + `organization_id`/`opportunity_id`, after reviewing the 017 triggers and 025 automation. |
| Action Center | **None.** | Phase 4: `business_development` source, overdue and stale signals. |
| Bookings, quotations (Capture Films) | **None.** `quote_requests` is immutable and must not change. | Phase 6: `bookings.opportunity_id` (nullable). |
| Projects, service agreements | **None.** A won opportunity is shown as "eligible for a project or agreement" (text only). | Phase 6: nullable `opportunity_id` on both, plus a reviewed flow for prospects without client accounts. |
| Invoices, payments, finance reports | **None.** No table is changed. Pipeline values are never written to finance tables or shown as revenue. | Phase 7 may compare won value with invoiced value, read-only. |
| Audit log | Every RPC writes `opportunity.*` actions (changed fields, not personal values). | — |
| Document numbering | `next_document_number('opportunity', 'OPP')`. | — |

---

## 10. Roles and security

| | Admin | Staff | Finance | Client |
|---|---|---|---|---|
| See pipeline, board, opportunity pages | Yes | Yes | No (route redirect; RLS returns nothing) | No |
| Create opportunities from qualified leads | Yes | Yes | 42501 | 42501 |
| Edit title, description, contact, value, close dates, next action, notes | Yes | Yes | 42501 | 42501 |
| Move through permitted stages, win, lose, close | Yes | Yes | 42501 | 42501 |
| Set the owner of an unassigned opportunity | Yes | Yes | 42501 | 42501 |
| Reassign ownership | Yes | 42501 | 42501 | 42501 |
| Reopen won, lost or closed | Yes | 42501 | 42501 | 42501 |
| Change permitted transitions | Yes | 42501 | 42501 | 42501 |
| See history | Yes | Yes | No | No |

Each rule is enforced three times:

1. route policy and the page guard (`requireBusinessDevelopment`, plus `isAdmin` for the admin-only screens);
2. the server action;
3. the database: RLS SELECT for `is_staff()`, table writes revoked, and `org_assert_staff()` / `org_assert_admin()` in each RPC.

The navigation link is never the only protection.

---

## 11. Database migrations and RPCs

### 057_opportunities.sql (tables)

- `opportunity_stages`, seeded with the 12 stages and locked by trigger.
- `opportunity_stage_transitions`, seeded with the §4.2 matrix.
- `opportunities`, with the constraints in §2.1.
- Guard trigger on `opportunities`:
  - the organisation must equal the lead's;
  - the contact must belong to the organisation;
  - the owner must be active admin or staff;
  - `sales_lead_id`, `business` and `organization_id` can't change.
- `opportunity_collaborators` (if P6 is approved).
- `opportunity_history`: append-only, plus an AFTER trigger that records stage, value, owner and close-date changes.
- RLS read policies for `is_staff()`; revoke writes; `set_updated_at` trigger.
- Indexes:
  - `(business, stage)`
  - `(owner_id, next_action_on)`
  - `(organization_id)`
  - `(sales_lead_id)`
  - `(stage, expected_close_on)`
  - history `(opportunity_id, created_at desc)`

### 058_opportunity_functions.sql (RPCs; SECURITY DEFINER, `search_path = public`, audited)

| Function | Who |
|---|---|
| `preview_opportunities_from_lead(lead)` (read) | admin, staff |
| `create_opportunities_from_lead(lead, rows jsonb)` | admin, staff |
| `save_opportunity(id, p jsonb)` (title, description, contact, expected close, next action, notes) | admin, staff |
| `set_opportunity_value(id, status, estimated, confirmed, currency, note)` | admin, staff |
| `set_opportunity_stage(id, to_stage, reason, note, p jsonb)` | admin, staff |
| `opportunity_stage_gaps(id, to_stage)` (read) | admin, staff |
| `assign_opportunity_owner(id, owner, note)` (staff: only when unassigned) | admin; staff limited |
| `set_opportunity_collaborators(id, uuid[])` | admin, staff |
| `reopen_opportunity(id, to_stage, reason)` | admin |
| `set_opportunity_transition(from, to, allowed, note_required)` | admin |
| `pipeline_totals(filters jsonb)` (read; per-currency sums that respect RLS) | admin, staff |

Internal helpers are not granted to users.

### 059_lead_conversion_safeguards.sql

Adds a trigger on `sales_leads` and `sales_lead_businesses` (decision P9):

- a lead with opportunities must stay qualified;
- a business can't be removed from a lead while it has an opportunity for that business.

No existing rows are touched. All existing leads have no opportunities.

### Rollback files

`down/059`, `down/058` and `down/057` (in that order). They drop only the new objects, delete only the `document_counters` rows for kind `opportunity`, and restore Phase 2 exactly. A database test applies 057–059, then the down files, then checks the schema matches 056.

**Conflicts checked:**

- Nothing in 057–059 alters an existing table except the new trigger on `sales_leads` / `sales_lead_businesses` (059).
- No finance, project, agreement, booking, quote, profile or enquiry table is changed.

---

## 12. Testing strategy

**Database (PGlite, `tests/opportunities-db.test.mjs`):**

- **Conversion:**
  - conversion from a qualified lead;
  - refused for new, assessing, on-hold, disqualified or archived leads;
  - multi-business conversion (3 businesses, 3 opportunities, one lead);
  - a second conversion of the same business is refused;
  - two concurrent conversions create one row.
- **Stage moves:**
  - every allowed transition succeeds;
  - every disallowed pair is rejected;
  - backward moves need a note;
  - nothing can move into `opened`;
  - entry criteria are enforced per stage.
- **Outcomes:**
  - won needs a confirmed value, close date and reason;
  - lost and closed need reasons;
  - "other" needs a note;
  - terminal stages can only be left through reopen;
  - reopen is admin-only, needs a reason, and clears the outcome while the history keeps it.
- **Owner:**
  - assignment;
  - staff can claim an unassigned opportunity;
  - staff reassignment is refused (42501);
  - finance and client owners are refused.
- **Value:**
  - currency CHECK (only UGX and USD);
  - amount rules per value status;
  - revisions write history.
- **History and audit:**
  - history rejects UPDATE, DELETE and TRUNCATE;
  - every RPC writes the expected audit action.
- **Integrity:**
  - organisation must equal the lead's;
  - contact must belong to the organisation;
  - the fixed columns can't change.
- **Stages and transitions:**
  - the stage table rejects inserts and deletes;
  - admin transition changes are audited, and staff changes are refused.
- **Lead safeguards (059):**
  - can't disqualify a lead with opportunities;
  - can't remove a business that has an opportunity.
- **Roles:** finance and client get 42501 on every RPC and read 0 rows.
- **Nothing created elsewhere:** no `invoices`, `payments`, `projects`, `service_agreements`, `bookings`, `auth.users` or `profiles` rows are created by any RPC, including winning.
- **Rollback:** down migrations restore 056 exactly. The Phase 1 and Phase 2 down tests are extended to unwind 059–057 first.

**Unit (`tests/opportunities-unit.test.ts`):**

- the stage list and transition helpers match the SQL seed;
- value formatting and per-currency totals (no conversion);
- validation (amounts with commas, dates, reasons);
- expected-close period filters.

**Server actions (`tests/opportunities-actions.test.mjs`, stubbed Supabase):**

- role refusals;
- error mapping (constraint and gap messages);
- the conversion payload;
- revalidated paths.

**Guards:**

- `workspace-nav` (new item, finance and client redirects);
- `ui-guards` (no `window.confirm`, no new-tab internal links);
- the Phase 2C privilege model (new tables read-only for `authenticated`).

**Full suite, `tsc` and `next build`:** run separately, not alongside the build (the PDF trace test reads `.next`).

**Browser (DEV, fictional records):**

- **Staff:**
  - converts the qualified `LD-2026-0001` (two businesses) into two opportunities, and a repeat attempt is blocked;
  - moves through stages, including a refused move and a backward move with a note;
  - revises the value, wins one opportunity and loses the other;
  - checks that the board, list filters and organisation section all reflect this.
- **Admin:** reassigns ownership, reopens the lost opportunity, and changes one transition switch.
- **Finance and client:** redirected.
- **Screenshots** saved to `phase2c-reports/phase3-screens/`.

---

## 13. DEV rollout and recovery

The new runner is `scripts/apply-migrations-057-059.mjs`, copied from the 054–056 runner (which ran cleanly). It will:

1. **Guard:** allow-listed ref `outuocpsotiozkpyksex`, the DB URL must match the ref, and writes need explicit confirmation.
2. **Recovery point:** `--snapshot=<dir>` must point to a fresh (≤ 6 h) `phase2c-dev-snapshot` for this project, whose files still match their sha256 and whose row counts equal the live database.
3. **Preflight:**
   - 056 is present (`leads_delete_staff` absent; `sales_leads` and `save_sales_lead` present);
   - the dependencies exist (`next_document_number`, `write_audit_log`, the asserts, the four business units);
   - 057–059 are applied only as a prefix (never out of order).
4. **Apply:** `--one` applies the next migration only, in a single transaction. Before COMMIT the runner checks:
   - that migration's objects (tables, RLS, grants, triggers, functions, seeded stages and matrix);
   - the columns, row count and content hash of every existing table, compared with the values before.

   Any difference rolls back and stops.
5. **Probes**, after 058, each in a transaction that is **rolled back**:
   - staff can convert the qualified test lead;
   - finance and client get 42501 and read nothing;
   - staff can't reassign, reopen or change transitions;
   - a disallowed move is refused;
   - winning creates no invoice, project or agreement;
   - nothing is left behind (rows, audit entries, counters, sign-in accounts).
6. **`--verify-only`** re-runs every check without writing.
7. **Reports:** `phase2c-reports/migration-057-059-report.<step>.json`.

**Recovery:**

- Each migration is a single transaction, so a failure leaves DEV unchanged.
- After a commit, the down files undo the change. The snapshot is the last resort.
- Production is not involved and still lacks 026–059; a production rollout is a separate approval.

---

## 14. Risks and dependencies

1. **Delivery records need client accounts.** A won prospect has no `client_id` yet, so Phase 6 must decide how a won opportunity becomes a project or agreement without auto-creating portal accounts.
2. **Mixed currencies.** Without conversion there is no single pipeline figure. This is deliberate (P7), and the per-currency totals must be clearly labelled.
3. **Lead budget vs per-business value.** Values start unknown for multi-business conversions, so early pipeline totals will undercount until owners enter estimates. The "no value" count makes this visible.
4. **Lead lock (P9) changes Phase 2 behaviour.** If rejected, leads could be disqualified while opportunities stay open, and the pages must show the mismatch instead.
5. **Transition switches (P2).** Administrators could make the pipeline too permissive or too strict. The fixed rules limit the damage, and every change is audited.
6. **No follow-up automation until Phase 4.** Overdue next actions show only on pipeline screens, not in the Action Center or email.
7. **Branch length.** Phases 1–3 share one unmerged branch (now 27 commits ahead of master). Review and merge will cover all three; consider reviewing Phases 1–2 before Phase 3 grows it.
8. **Dev-server speed.** Saves took 5–16 s on the dev server against remote DEV. This should be measured in a production build before judging the board's responsiveness.
9. **Pre-existing failing test.** "Scripts never read .env files" fails because `phase2c-dev-snapshot.mjs` (from 4966dee) reads `.env.phase2c`. The new runner is not named `phase2c-*`, so it isn't scanned, but the failure stays until decided (P14).

---

## 15. Incremental implementation plan (after approval)

Each increment is committed separately on `portal/client-acquisition-phase-1`. Nothing is pushed.

1. **Migrations 057–059, rollback files, database tests** (§12 database list); extend the Phase 1 and 2 down tests and the test harness grants.
2. **Libraries and actions:** `lib/pipeline/{stages,value,validate,dates}.ts`, `lib/actions/pipeline.ts`, unit and action tests.
3. **Pipeline list, opportunity page, conversion dialog on the lead page**, navigation, route guards, nav tests.
4. **Board view, organisation and lead Opportunities sections, admin transitions screen**, UI guard tests.
5. **DEV rollout:**
   - fresh snapshot;
   - the 057–059 runner, one migration at a time with verification;
   - browser tests for all four roles and screenshots;
   - full suite, `tsc` and `next build`;
   - `docs/CLIENT-ACQUISITION-PHASE-3.md`;
   - the completion report.

Phase 4 (activities, follow-ups, tasks, Action Center), Phase 5 (procurement), Phase 6 (proposals, quotations,
project and agreement links), Phase 7 (dashboards, forecasting, exchange rates) and Phase 8 (AI) are not started.

---

## 16. Decisions requiring approval

| # | Decision | Recommendation |
|---|---|---|
| P1 | The 12 stages and their codes (§3) | Approve as listed. |
| P2 | Transition control | Fixed rules in the database plus an admin screen for the adjustable pairs (§4.2). The alternative is a fixed matrix with no screen. |
| P3 | Entry criteria | A value (estimated or confirmed) and an expected close date from Proposal submitted; a confirmed value, close date and reason to win. |
| P4 | Reopening | Admin only, with a reason, for won, lost and closed; won only while nothing is linked to it. |
| P5 | Ownership | Staff can claim or assign unassigned opportunities; only admin reassigns. |
| P6 | Collaborators | Include a simple collaborator list with no extra permissions (or defer it to Phase 4). |
| P7 | Currency | Per-currency totals only; no conversion or exchange-rate table in Phase 3. |
| P8 | Weighted pipeline | Not in Phase 3: unweighted open, late-stage, won and lost totals. |
| P9 | Lead after conversion | A lead with opportunities must stay qualified, and its converted businesses can't be removed (migration 059). |
| P10 | Source lead required | Every opportunity comes from a qualified lead. No direct opportunities; procurement notices (Phase 5) will become leads first. |
| P11 | Board interaction | A board with a Move control using the same dialog; no drag-and-drop in Phase 3. |
| P12 | After a win | Offer, never apply automatically, an update to the organisation's business relationship (`active_client`) via the existing audited action. |
| P13 | Navigation | `/admin/pipeline` (list and board) under Business development, for admin and staff. |
| P14 | Pre-existing test failure | Fix the `.env` read in `phase2c-dev-snapshot.mjs` (have the caller pass the environment, as the guard test expects) as a small separate commit, or leave it as a known issue. |
