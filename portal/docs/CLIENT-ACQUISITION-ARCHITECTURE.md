# SCH Portal: Client Acquisition and Business Development, architecture audit

Status: audit and recommendation only. No source files, migrations, packages or navigation were changed.
Audited: branch `portal/workspaces-phase-a` (HEAD `7f75f47`), migrations `001` to `050`, 15 December 2026.
Every claim below was checked against the code. File references are relative to `portal/`.

---

## A. Existing architecture

### A.1 What the "Business Management System" is today

| Layer | What exists | Where |
| --- | --- | --- |
| Public marketing site | Static HTML/Tailwind on Cloudflare Pages (`synergywebsite` project). Quote and enquiry forms post to the portal. | repo root, `site-v2/`, `_deploy/` |
| Portal (the BMS) | Next.js 15 App Router, React 19, TypeScript, Tailwind. Server components + server actions (`lib/actions/*`, 25 files) + a few route handlers (`app/api/*`). | `portal/` |
| Database | Supabase Postgres. 50 forward migrations, RLS on every table, many `SECURITY DEFINER` RPCs that enforce business rules in SQL. Down migrations exist for 026 and 042–050. | `supabase/migrations/` |
| Hosting | Vercel (`vercel.json`, region `iad1`). | `vercel.json` |
| Background jobs | Two Vercel crons, both daily: provider monitoring (`/api/internal/provider-monitoring/run`) and delivery cleanup (`/api/internal/deliveries/cleanup`). No queue. | `vercel.json` |
| Email | Resend over `fetch`, no-ops when `RESEND_API_KEY` is absent. | `lib/email/notify.ts`, `lib/quote/notify.ts` |
| Files | Supabase Storage private buckets (`deliverables`, `agreement-documents`) and Cloudflare R2 for client deliveries. | `lib/delivery/r2.ts`, migrations 002, 038, 042 |
| PDFs | `@react-pdf/renderer` templates for invoice, service invoice and receipt, with a shared brand theme. | `lib/pdf/*` |
| Payments | Paystack initiate + webhook, manual payments. | `app/api/paystack/*`, `lib/finance/*` |
| Tests | 76 test files on Node's test runner; database tests run the real migrations in PGlite. | `tests/`, `tests/helpers/db.mjs` |
| Academy | A separate system (`synergymultimediaacademy.com`) with its own sign-in. The portal only links to it. | `lib/navigation/workspaces.ts` |

### A.2 Authentication and roles
- Supabase Auth. Every signed-in user has one `profiles` row (`profiles.id = auth.users.id`).
- Roles (`app_role` enum): `admin`, `staff`, `finance`, `client`. A single source of truth in `lib/security/roles.ts`, mirrored by SQL helpers `is_staff()` / `is_admin()` (archived accounts excluded) and route redirects in `adminRouteRedirect()` (middleware).
- Defence in depth is the established pattern: navigation hides, middleware redirects, server actions re-check, RLS and `SECURITY DEFINER` functions decide.
- There is **no business-scoped access**: every admin/staff user sees every division's records (`docs/PORTAL-WORKSPACES-PHASE-A.md` §5).

### A.3 Navigation
`lib/navigation/workspaces.ts` defines four business workspaces plus shared areas:

- Workspaces: **Concepts Hub** (Dashboard, Enquiries, Projects, Support, Systems), **Capture Films** (Quotations, Price list), **Creative Hub** (no screens yet, note only), **Multimedia Academy** (external links + legacy course list).
- Shared: **Customers and contacts** (Clients), **Finance** (Agreements, Invoices and payments), **Action Center**, **Administration** (Operations, Services, Team).

The file's own rules: link only routes that exist; each item's `roles` mirrors the server checks; hiding a link is not authorisation.

### A.4 Data model relevant to client acquisition

| Table | What it is | Relevance |
| --- | --- | --- |
| `profiles` | Sign-in identity **and** the client record. Company is the free-text `company_name`; plus `phone`, `billing_address`, `tax_id`, `archived_at`. | Clients exist only as auth accounts. There is **no organisation entity** and no contacts that are not portal users. |
| `leads` (003) | Inbound web enquiries: `name`, `email NOT NULL`, `phone`, `service_interest`, `message`, `status` (`new/contacted/converted/archived`), `source`, `converted_client_id`. | A person-centred intake inbox. Not an organisation or pipeline record. |
| `bookings` (001, 039) | Consultations, packages, academy enrolments, custom requests; `lead_id`, `metadata.business` (free text), unique `request_id`. Shown with leads as "Enquiries". | Intake and scheduling, linked to the lead. |
| `submit_quote_request()` (039, 040) | Atomic public intake: rate limiting, idempotency, lead + booking + `ENQ-YYYY-NNNN` reference in one transaction. | Reusable intake path; must keep working. |
| `quote_catalogs`, `quote_requests`, `quote_reviews` (040) | Capture Films priced quotation engine: versioned immutable catalogue, immutable customer submission, append-only admin reviews. `business` CHECK = `capture_films`. | The existing quotation engine (customer-driven, Capture Films only). |
| `service_packages`, `service_package_items` (037, 038) | Agreement templates with default scope, response targets and discounts. | Reusable as proposal building blocks. |
| `service_agreements` (015, 038) | Contracts **with proposal states**: `draft → sent → accepted → active…`, `sent_at`, `accepted_at`, `accepted_by_name/title`, signed PDF, scope included/excluded, `responsible_staff_id`. PDF preview at `/api/agreements/[id]/preview`. | The existing proposal engine for recurring/retainer work. Requires `client_id NOT NULL` (a profile). |
| `projects` (001) | `client_id NOT NULL`, `booking_id`, status enum `lead, quoted, active, review, completed, archived`. | `lead`/`quoted` are early pipeline states on projects, a sign of the missing pipeline. |
| `invoices`, `invoice_line_items`, `payments`, `receipts` | Finance with DB-computed totals, atomic numbering (`next_document_number`), delete guards, `scope_of_work`, `document_style`. Finance-role only. | Target of conversion; should not be changed for CRM. |
| `tasks` (017, 025) | Operational tasks: `client_id NOT NULL`, links to system/resource/agreement/incident/suspension, `assigned_to`, `priority`, `due_at`, `automation_key`, same-client integrity triggers, `check_no_secrets_in_text`. | Reusable for follow-ups only if extended (client is mandatory today). |
| `action_items` (023–025) | The Action Center: generic, source-tagged, deduplicated "needs attention" signals (`dedupe_key` partial unique index). | Ready-made home for overdue follow-ups and tender deadlines. |
| `provider_operation_proposals` (022), `automation_rules`/`automation_runs` (025) | Propose → explicit admin approval → execute → verify → audit; closed rule catalogue with risk classes. | The pattern an AI assistant must follow. |
| `audit_logs` (001, 010) | Append-only (trigger), admin-readable, written by `write_audit_log()` and DB triggers; app writer `lib/audit.ts` redacts secrets. | Reuse as is. |
| `document_counters` (010) | Atomic per-year numbering. | Reuse for `OPP-` / `PRO-` references. |

### A.5 Reusable functionality (do not rebuild)
1. Role helpers, middleware redirects, `is_staff()` RLS helper, `requireStaffApi()`.
2. Public intake `submit_quote_request()` with rate limiting and idempotency.
3. Capture Films quotation engine; agreements with sent/accepted proposal lifecycle; service packages as templates.
4. PDF theme and templates; private document buckets.
5. Atomic numbering; append-only history pattern (`quote_reviews`, `audit_logs`).
6. Action Center (`action_items`) and the daily cron entry point.
7. Resend email helper; `check_no_secrets_in_text()` text guard.
8. UI kit: `app/ux.css` (`.ux` scope, Plus Jakarta Sans, navy/stone/orange tokens, square status markers, tables that stack below 768px), `components/ux/*` (shell, dialog, feedback/confirm, primitives), `nav-link`.
9. PGlite migration test harness.

### A.6 Gaps
1. **No organisation entity.** A company with three staff becomes three unrelated client accounts with matching free text.
2. **No contacts outside sign-in accounts.** You cannot record a hotel's marketing manager without creating an auth user.
3. **No pipeline, no opportunities, no stage history, no forecast.**
4. **No interaction log** (calls, visits, WhatsApp). Only lead status and booking metadata.
5. **No division tagging** on leads, projects, clients, invoices (only quote tables and academy enrolments).
6. **No advertised-procurement tracking** (RFQ, RFP, prequalification).
7. **No one-off quotation/proposal document for prospects.** Agreements and invoices both require a client account.
8. **Lead conversion creates an auth invite immediately** (`convertLead` in `lib/actions/bookings.ts`), which is wrong for a prospect who has not bought anything.
9. **No AI integration** of any kind (no Anthropic/OpenAI SDK, no MCP). No in-app notifications table.
10. Docs drift: `docs/PORTAL-PHASE2-IA.md` still says Sora/Inter (now Plus Jakarta Sans); `README.md` lists only migrations 001–004.

---

## B. Recommended system placement

### B.1 Recommendation
**Build Client Acquisition inside the existing portal as a shared area, not a standalone app and not a single division's workspace,** and make the new Organisation record the master of the existing "Customers and contacts" area.

Why: the pipeline spans all four divisions (shared, like Finance and Action Center); conversion must flow into existing projects, agreements and invoices in the same database; the workspaces file already separates "workspace" from "shared"; there is no Sales section to nest under, and "Customers and contacts" already exists as the natural owner of organisations and contacts.

### B.2 Proposed navigation (proposed, not implemented)

```
Workspaces
  Concepts Hub      Dashboard · Enquiries · Projects · Support · Systems · Pipeline*
  Capture Films     Quotations · Price list · Pipeline*
  Creative Hub      Pipeline*            (its first real screen)
  Multimedia Academy  Academy system ↗ · Partnerships pipeline*
Shared
  Business development (new)
    Pipeline            /admin/pipeline          board + list, all divisions
    Tenders and RFQs    /admin/tenders           advertised procurement
    Follow-ups          /admin/follow-ups        my/overdue follow-ups
  Customers and contacts (existing, extended)
    Organisations       /admin/organisations     prospects and clients, one record each
    Contacts            /admin/contacts          people at organisations
    Client accounts     /admin/clients           existing screen, relabelled
  Finance · Action Center · Administration       unchanged
```
`*` = the same Pipeline screen pre-filtered by URL (`/admin/pipeline?business=capture_films`), so workspaces get division views without duplicate screens.

Enquiries (`/admin/leads`) stays as the inbound inbox. It gains a triage action: "Link or create organisation and opportunity" in place of the immediate account invite.

### B.3 Access (proposed defaults)
| Area | admin | staff | finance | client |
| --- | --- | --- | --- | --- |
| Organisations, contacts, pipeline, activities, follow-ups | full | create/edit; no delete/merge | read-only (decision) | none |
| Lead-scoring criteria, stage rules, merges, hard deletes | yes | no | no | none |
| Won/lost with value, convert to client | yes | yes (audited) | no | none |
| Tenders and RFQs | full | full | read | none |

New helpers in `lib/security/roles.ts` (for example `canUseBizDev = isOperationalStaff`, `canConfigureBizDev = isAdmin`), new prefixes in the route tables, and RLS via `is_staff()` / `is_admin()`. Business-scoped access is **not** in v1, but every record carries `business` so it can be added later without a backfill.

---

## C. Database impact

### C.1 Reuse unchanged
`audit_logs` + `write_audit_log()`, `document_counters` + `next_document_number()`, `action_items`, `service_packages`, `quote_catalogs/requests/reviews`, `invoices` and the rest of finance, `check_no_secrets_in_text()`, `is_staff()`/`is_admin()`.

### C.2 Extend (additive, nullable columns)
| Table | Change | Why |
| --- | --- | --- |
| `profiles` | `organization_id uuid NULL → organizations` | A client account belongs to an organisation. Identity stays in `profiles`. |
| `leads` | `organization_id`, `opportunity_id` (NULL) | Triage links an enquiry to the master records. |
| `bookings` | `opportunity_id` (NULL) | Links intake and Capture Films quotations (via `quote_requests.booking_id`) to the pursuit. Do **not** add it to `quote_requests`: that table is immutable by trigger. |
| `projects` | `opportunity_id` (NULL) | Won opportunity → delivered work. |
| `service_agreements` | `opportunity_id` (NULL) | Won opportunity → recurring contract/proposal. |
| `tasks` | `organization_id`, `opportunity_id` (NULL); `client_id` becomes nullable with `CHECK (client_id IS NOT NULL OR organization_id IS NOT NULL)` | One task system for operations and sales. Needs review of the 017 integrity triggers and the 025 automation `no_client` path before it ships. |
| `action_items` | extend `source` CHECK with `business_development`; new `event_type`s (`follow_up_overdue`, `tender_deadline`, `opportunity_stale`) | Reuse the Action Center. |

Invoices are linked through project/agreement, not directly, so finance tables and their triggers are not touched.

### C.3 New tables (genuinely missing)

```
business_units (code PK: concepts_hub | capture_films | creative_hub | academy, label)
      ▲                      ▲
organizations ──1:*── organization_businesses (org, business, relationship_status, account_owner)
   │  1:*                                   prospect | active_client | former_client | partner | not_a_fit
   ├── organization_contacts (people; optional profile_id when they get a portal account)
   ├── opportunities ──1:*── opportunity_stage_changes (append-only)
   │        │         ──1:*── opportunity_scores (per criterion, versioned criteria)
   │        └── links: bookings, projects, service_agreements (via their opportunity_id)
   ├── sales_activities (org required; contact, opportunity optional)
   └── procurement_notices (issuer org optional) ──0..1── opportunities
qualification_criteria (key, label, weight, scale, active, version)
```

**`organizations`**: `kind` (`organisation` | `individual`, because Capture Films serves private individuals such as wedding clients), `name`, `normalized_name` (generated), `sector`, `sub_sector`, `org_type`, `district` (Kampala/Wakiso…), `address`, `geo_lat/lng`, `website`, `website_domain` (generated), `social_links jsonb`, `public_phone`, `public_email`, `description`, `potential_needs`, `lead_source`, `research_status` (`unresearched/researching/verified/needs_update`), `lifecycle` (`prospect/client/former_client/partner`), `owner_id`, `created_by`, `archived_at`, `merged_into_id`, timestamps.

**`organization_contacts`**: `organization_id NOT NULL`, `full_name`, `job_title`, `department`, `phone`, `email`, `role` (`decision_maker/marketing/procurement/management/finance/other`), `preferred_channel` (`phone/email/whatsapp/visit`), `notes`, `source`, `consent_basis`, `profile_id NULL → profiles`, `archived_at`.

**`opportunities`**: `reference` (`OPP-YYYY-NNNN`), `organization_id NOT NULL`, `business NOT NULL → business_units`, `title`, `kind` (`prospect` | `procurement`), `stage` (CHECK of the 12 stages: `new_prospect, researching, qualified, contacted, meeting_scheduled, needs_assessment, proposal_preparation, proposal_submitted, negotiation, won, lost, dormant`), `primary_contact_id`, `owner_id`, `estimated_value`, `currency`, `probability`, `recurring` + `recurring_period`, `expected_close_on`, `proposal_submitted_on`, `lost_reason`, `next_action_on`, `score` (cached), timestamps, `closed_at`. Stage changes go through one RPC that writes `opportunity_stage_changes` and the audit log.

**`qualification_criteria`** + **`opportunity_scores`**: configurable weights (seed: relevance, evidence of demand, contract value, likelihood, recurring potential, decision-maker access, supplier opportunity). Scores reference the criteria version so old scores stay explainable when weights change.

**`sales_activities`**: `type` (`call/email/meeting/visit/whatsapp/note`), `direction`, `occurred_at`, `summary`, `outcome`, `organization_id NOT NULL`, `contact_id`, `opportunity_id`, `author_id`, `ai_generated boolean`. Follow-ups are `tasks` rows (C.2), not a second task system.

**`procurement_notices`**: `kind` (`prequalification/rfq/rfp/eoi/vendor_registration/tender`), `title`, `issuer_organization_id`, `issuer_name_raw`, `source_name`, `source_url`, `published_on`, `deadline_at`, `clarification_deadline_at`, `eligibility`, `instructions`, `estimated_value`, `currency`, `businesses text[]`, `status` (`identified/reviewing/go/no_go/preparing/submitted/awarded/not_awarded/withdrawn/expired`), `verification_status`, `opportunity_id` (set on "go"), documents in a private bucket. This keeps advertised procurement separate from ordinary leads until the team decides to pursue it.

### C.4 Integrity, duplicates, indexing
- FKs `ON DELETE RESTRICT` from opportunities/activities to organisations; archive and merge instead of delete (same policy as clients).
- Duplicate prevention: partial unique index on `website_domain`; unique `(organization_id, lower(email))` on contacts; a "possible duplicates" check on create using `normalized_name` (optionally `pg_trgm` similarity, a Postgres extension enabled in Supabase, not an npm package); an admin-only `merge_organizations()` RPC that re-points children and records `merged_into_id`.
- Indexes: `opportunities (business, stage)`, `(owner_id, next_action_on)`, `(organization_id)`; `sales_activities (organization_id, occurred_at desc)`, `(opportunity_id)`; `procurement_notices (status, deadline_at)`; `tasks (organization_id)`, `(opportunity_id)`.
- History: stage changes and scores append-only; audit triggers on organisations/opportunities like the finance triggers in 010.
- Validation: CHECK constraints for vocabularies and lengths, `check_no_secrets_in_text` on free text, server-side validators in `lib/bizdev/validate.ts` (same split as `lib/quote/validate.ts`).

### C.5 Migration considerations
- Next numbers: `051+`. Ship each with a `down/` file (convention since 042) and a PGlite test.
- **Backfill of existing clients:** generate candidate organisations from `profiles.company_name` (normalised), show them on a review screen, and link only after a person confirms. Clients without a company become `kind = individual`. Never auto-merge.
- `business_units` seeds the four codes. Later, the `business IN ('capture_films')` CHECKs on quote tables can become FKs (separate migration, not required now).
- Tasks change (nullable `client_id`) is the only change to an existing constraint; isolate it in its own migration with a rehearsal against a copy (`docs/BACKUP-AND-RECOVERY.md`).
- Supabase free-tier size (500 MB) is fine for CRM text; store tender documents in a private bucket or R2, not in rows.

---

## D. Integration architecture

### D.1 Authentication and permissions
Reuse Supabase Auth and roles; no new identity system. Prospects and contacts are **records, not users**. A portal account is created only at conversion, from a chosen contact, using the existing invite/client flow, and linked back with `profiles.organization_id` and `organization_contacts.profile_id`.

### D.2 Application layer
- Server actions in `lib/actions/bizdev.ts` (or split by entity), calling RPCs for multi-row writes (stage change, convert, merge). Same `ActionResult` and `safeError` conventions as `lib/actions/quotes.ts`.
- Pure logic (scoring, stage rules, duplicate normalisation, forecast) in `lib/bizdev/*.ts`, unit-tested like `lib/operations/*`.
- **Conversion RPC** `convert_opportunity_to_client(opportunity_id, contact_id, create_project bool, create_agreement bool)`: marks won, sets org lifecycle and per-division relationship, links/creates the client profile and project or draft agreement, one transaction, audited.
- No new public API in v1. The only external entry stays `/api/quote`.

### D.3 Notifications and background jobs
- Add one daily cron route, `/api/internal/bizdev/daily`, using the same internal-secret pattern as the existing crons. It raises `action_items` for overdue follow-ups, tenders within N days of deadline and opportunities with no activity for N days (deduplicated), and sends one digest email per owner via Resend.
- Daily cadence is enough for sales follow-ups and avoids new infrastructure. No queue is needed.

### D.4 Proposals and quotations
- **Recurring/retainer work:** use `service_agreements` (draft → sent → accepted) with packages as templates; set `opportunity_id`. Requires the organisation to have a client account first, so either convert before sending or (decision) allow agreements to reference an organisation.
- **Capture Films:** keep the existing quotation engine; link via `bookings.opportunity_id`.
- **One-off project quotations for prospects (gap):** do not create a parallel pricing engine. Phase 6 adds a `proposals` record (opportunity-scoped, versioned, line items modelled like `service_package_items`, PDF from the existing `lib/pdf` theme, `PRO-` numbering, submitted/accepted dates). On acceptance it seeds the draft invoice or agreement. Until then, Phase 3 tracks proposal dates, value and an uploaded PDF on the opportunity.

### D.5 AI readiness (assessment only)
Nothing exists today, but the platform has the right foundations: RLS, typed server actions, append-only audit and a proven **propose → approve → apply** pattern (022, 025).

Recommended approach:
1. **One tool layer for people and AI.** Build Phase 1–7 logic as typed functions in `lib/bizdev/*`; the assistant calls the same functions, so it cannot do anything the UI cannot.
2. **Run as the signed-in user, never the service role.** RLS then limits the AI exactly as it limits that user.
3. **Read freely, write only proposals.** An `ai_suggestions` table (kind, target, payload, sources, status `proposed/accepted/rejected`, `decided_by`) holds new organisations, enrichment, scores, stage moves and drafts. A person accepts; an RPC applies and audits it (`details.origin = 'ai'`).
4. **Unverified by default.** AI-sourced facts carry source URLs and `research_status = unverified`; only a person can mark verified.
5. **Never sends.** Emails and WhatsApp messages are saved as drafts on the activity log; sending is a human click.
6. **Integration path.** First, server-side Claude API calls from Next.js route handlers (key in Vercel env, server-only) for drafting, briefs, weekly reports and duplicate checks. Later, a remote MCP server (a route in the portal) exposing the same read tools and proposal tools to Claude apps. A remote MCP connector needs an OAuth authorisation flow; confirm what Supabase Auth supports for that before committing, or put a small auth layer in front.
7. **Web research** runs through Claude's tools, not scraping jobs in the portal; results land as suggestions with citations.
8. Controls: per-user rate limits (reuse the hashed-event pattern from `quote_intake_events`), cost logging, a kill switch env flag.

### D.6 Security and audit
- RLS on every new table; `REVOKE` table privileges as in 013; writes for multi-row changes only through `SECURITY DEFINER` RPCs with `search_path = public`.
- Audit: stage changes, value changes, conversions, merges, deletes, scoring-config changes, AI suggestion decisions.
- **Personal data.** Contacts are personal data under Uganda's Data Protection and Privacy Act 2019: record the source and basis for each contact, keep only business contact details, support correction and removal, and keep personal numbers out of exports and AI prompts unless needed.

---

## E. Implementation roadmap

Each phase is a separately reviewed migration + screens + tests, in the existing style.

| Phase | Scope | Depends on |
| --- | --- | --- |
| **0. Decisions and groundwork** | Confirm the decisions in G.2; `business_units`; roles helpers; empty nav group behind admin-only flag. | none |
| **1. Organisations and contacts** | `organizations`, `organization_businesses`, `organization_contacts`; `profiles.organization_id`; list/detail screens; duplicate check; merge (admin); client backfill review screen; relabel Clients to "Client accounts". | 0 |
| **2. Lead qualification** | `qualification_criteria`, scoring UI on organisation/opportunity, admin weights screen, Enquiries triage (link/create organisation, stop immediate invite). | 1 |
| **3. Sales pipeline** | `opportunities`, stage history, stage RPC, board + list views, division filters, workspace deep links, proposal dates/value/upload on the opportunity, won/lost/dormant. | 1, 2 (score optional) |
| **4. Activities and follow-ups** | `sales_activities`, `tasks` extension, timeline on organisation/opportunity, Follow-ups screen, daily cron + Action Center signals + digest email. | 3 |
| **5. Supplier opportunities** | `procurement_notices`, documents bucket, go/no-go → opportunity, deadline signals. | 3, 4 |
| **6. Proposals and quotations** | `opportunity_id` on bookings/projects/agreements, conversion RPC, `proposals` document with PDF (if approved), Capture Films link. | 3 |
| **7. Dashboards and reporting** | Pipeline cards on `/admin`, forecast and conversion by division/sector/source, win/loss reasons, activity volume; CSV export like `/admin/reports`. | 3–6 |
| **8. AI assistant** | `ai_suggestions`, server-side Claude calls, then remote MCP; drafts, briefs, weekly report, duplicate detection, overdue detection. | 1–7 |

A minimal useful release is Phases 1, 3 and 4.

---

## F. Risks and recommendations

1. **Client = auth account (highest impact).** Do not create auth users for prospects; keep `profiles` as identity only and link to `organizations`. Change `convertLead` behaviour in Phase 2.
2. **Duplicate organisations.** `company_name` is free text across client accounts. Backfill only through human review; enforce domain uniqueness and duplicate warnings.
3. **No division tagging today.** Division reporting on historic projects/invoices is unreliable until linked through opportunities or a separate, approved backfill (`PORTAL-WORKSPACES-PHASE-A.md` §6.4 is still open).
4. **Third quotation engine.** The quote tables and agreements already cover two cases; add `proposals` only for one-off prospect quotes, reusing packages and PDF theme.
5. **Tasks constraint change** touches operational integrity triggers and automation; isolate, test in PGlite, rehearse.
6. **Immutability triggers** (`quote_requests`, `quote_catalogs`) silently allow new columns; link from mutable tables (bookings) instead.
7. **Permissions drift.** New routes must be added in three places (nav roles, `roles.ts` prefixes, RLS) plus the role-matrix verification script.
8. **AI accuracy and data protection.** Unverified-by-default, proposal-only writes, no auto-send, minimal personal data in prompts.
9. **Daily-only crons** limit reminder precision to a day; acceptable for sales, revisit if same-day reminders are needed.
10. **Working tree.** This branch carries uncommitted, unrelated `site-v2` changes. Start the CRM work on its own branch from `master` once `portal/workspaces-phase-a` is merged.
11. **Docs drift.** Update `README.md` migration list and the design-system note in `PORTAL-PHASE2-IA.md`.

---

## G. Final architecture recommendation

### G.1 Recommendation
Build Client Acquisition **inside the SCH portal** as:
- a new shared **Business development** area (Pipeline, Tenders and RFQs, Follow-ups), with per-division pipeline links inside each workspace, and
- an extended **Customers and contacts** area whose master record is a new **Organisation**, with Contacts, and the existing client accounts linked to it.

In the database, add organisations, contacts, opportunities (with stage history and scores), activities and procurement notices; tag every pursuit with one of four `business_units`; link won opportunities into the existing bookings, projects and agreements; reuse `tasks`, `action_items`, `audit_logs`, numbering, PDF and email. Keep finance tables unchanged. Prepare for Claude through a single permission-checked tool layer and a proposal-and-approval table modelled on the existing provider-operations pattern.

### G.2 Decisions needed before Phase 1
1. Finance role: read-only pipeline access, or none?
2. Should staff see all divisions' pipelines, or is business-scoped access needed soon?
3. Agreements for prospects: convert to a client account before sending, or allow agreements to reference an organisation?
4. Approve the `proposals` document for one-off quotations (Phase 6), or keep proposals as uploaded PDFs for now?
5. Confirm the 12 stages as a fixed list (recommended for stable reporting) rather than user-editable.
6. Confirm individuals (for example wedding clients) are organisations of `kind = individual`.
