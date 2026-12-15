# Client Acquisition, Phase 4: Activities and Follow-ups (plan for review)

**Status:** plan only. Nothing in this document is implemented. No migration, table, screen, action or job has been
created, and the DEV database has not been changed.

Branch `portal/client-acquisition-phase-1` at `891942f`, working tree clean. DEV `outuocpsotiozkpyksex` is at
migration 059 (final verify-only 36/36 on 15 Dec 2026). Nothing has been pushed, merged or deployed. All database
inspection for this plan was read-only.

Decisions that need approval are marked **A1–A18** and listed together in section 15.

---

## 1. Current architecture findings

Checked against the code and the live DEV schema (read-only), not only against the earlier documents.

### 1.1 Verified: the Client Acquisition records (Phases 1–3)

| Table | Relevant facts |
|---|---|
| `organizations` | Soft archive (`archived_at`); `merged_into_id` on organisations merged into another; `owner_id`; `lifecycle` |
| `organization_contacts` | Belongs to one organisation; soft archive; `profile_id` link to a client sign-in, if any |
| `organization_businesses` | Relationship per business (`business_code`, `relationship_status`, `account_owner_id`) |
| `business_units` | Four codes: `academy`, `capture_films`, `concepts_hub`, `creative_hub` |
| `sales_leads` | `organization_id` is **nullable** (a lead can exist before its organisation is known); `contact_id`; `owner_id`; `next_action` + `next_action_on DATE`; soft archive |
| `opportunities` | One per lead and business; `organization_id` NOT NULL and immutable; `contact_id`; `owner_id`; `next_action` + `next_action_on DATE`; outcome `open/won/lost/closed` |
| `sales_lead_history`, `opportunity_history` | Append-only (triggers refuse UPDATE, DELETE, TRUNCATE); events written inside the RPCs |
| `audit_logs` | Immutable (`audit_logs_immutable`); written through `write_audit_log(action, table, id, old, new, details)` with `actor_role` |

Foreign keys from leads and opportunities to organisations and contacts are `ON DELETE RESTRICT`. Nothing in
Phases 1–3 deletes records: everything is archived.

### 1.2 Verified: security pattern

- `is_staff()` is true for `admin` and `staff`. `is_admin()` and `is_finance()` also exist.
- Phases 1–3 tables have RLS with **one read policy, `is_staff()`**. Authenticated users have no direct INSERT,
  UPDATE or DELETE grant. Every write goes through a `SECURITY DEFINER` RPC with `SET search_path = public`, which
  checks the role, writes history and writes `audit_logs`.
- Routes use `requireBusinessDevelopment({ adminOnly? })`. `adminRouteRedirect` sends finance to `/admin/invoices`
  and clients to `/client`. Admin-only pages are listed in `ADMIN_ONLY_PREFIXES` and `STAFF_BLOCKED_PREFIXES`.
- DEV accounts: 2 admin, 1 staff, 1 finance, 2 client.

### 1.3 Verified: existing task and alert tables (and why they are not suitable)

| Table | What it is | Why it is not the home for Business Development follow-ups |
|---|---|---|
| `tasks` (017) | Operations tasks for systems, resources, agreements, incidents | `client_id` is a **required** reference to a client sign-in profile, and prospects have none. **Finance can read it** (`tasks_select_finance`). Authenticated users write it directly, without RPCs. Reusing it would mean altering an existing table and showing prospect data to finance |
| `action_items` (023) | Action Center for operational signals, with `dedupe_key` and a unique index on open items | `source` and `event_type` are fixed lists of provider events. **Finance can read it.** It models alerts, not commitments |

Both stay untouched. Their **patterns** are reused: priority vocabulary `low/normal/high/urgent` (tasks) and a
unique dedupe key for "one open notice per subject" (action_items).

### 1.4 Verified: notification, email and scheduling infrastructure

| Capability | Exists? | Detail |
|---|---|---|
| In-app notifications | **No** | No table, no bell, no unread counts anywhere in the app |
| Notification preferences | **No** | Nothing stored per user |
| Email | **Yes, optional** | `lib/email/notify.ts` sends through Resend if `RESEND_API_KEY` is set. It returns `sent`, `skipped` (not configured) or `failed`, so callers never claim a message went out when it did not. Used for client-facing emails (projects, bookings, deliveries, agreements) |
| Scheduled jobs | **Yes, controlled** | `vercel.json` has two **daily** Vercel Cron entries (`/api/internal/provider-monitoring/run` 00:00 UTC, `/api/internal/deliveries/cleanup` 01:30 UTC). Both routes **fail closed** without `CRON_SECRET` and accept no identifiers from the request |
| Reminder de-duplication | **Yes, as a pattern** | Delivery reminders record `client_notified_at` / `review_requested_at` on the record and only send when empty |
| Single-flight runs | **Yes** | Provider monitoring claims a run slot before executing (`begin_monitoring_run`) |

Not verified: whether the Vercel project is on a plan that allows more than daily cron runs. Both existing entries
are daily, which suggests the Hobby limit applies. This plan therefore assumes **at most one scheduled run per day**.

### 1.5 Verified: dates and time zone

- Date fields that people choose (`next_action_on`, `expected_close_on`) are `DATE`. Moments are `TIMESTAMPTZ`
  stored in UTC.
- The UI uses Africa/Kampala: `todayInKampala()`, `formatDay()` and `isOverdue()` in `lib/sales-leads/dates.ts`.
  Delivery emails and quotes also format in Kampala.
- Known gap carried from Phase 3: some SQL checks use the database date (UTC) for "today". Kampala is UTC+3 with no
  daylight saving, so from 00:00 to 03:00 Kampala time the two disagree. Phase 4 SQL will use
  `(now() AT TIME ZONE 'Africa/Kampala')::date` explicitly.

### 1.6 Verified: screens and navigation

- Business development navigation has Lead qualification (`/admin/qualification`) and Sales pipeline
  (`/admin/pipeline`). Organisations and Contacts sit under the clients group.
- Detail pages exist for organisations, leads and opportunities.
- **There is no contact detail page.** `/admin/contacts` is a list whose rows link to the organisation. The brief
  asks for a timeline on contact pages, so this is a decision (A12).
- UI conventions: `ux-*` classes, `Section`, `EmptyState`, `StatusMark`, dialogs for edits, tables rather than
  cards, sentence case, sharp corners.

### 1.7 Found during inspection: pre-existing gap in organisation merging

`merge_organizations` (053, Phase 1) was written before leads and opportunities existed. When organisation A is
merged into B:

- A's contacts move to B;
- A's **leads and opportunities stay on A**, which is now archived and marked as merged.

A lead's contact can therefore end up belonging to B while the lead belongs to A. Nothing reports this today: the
consistency trigger runs only when the lead itself is saved. This is outside Phase 4, but activities would inherit
the same problem, so section 8.4 explains how Phase 4 avoids it without changing the merge function. The fix to
`merge_organizations` itself is listed as a separate follow-up (A14).

### 1.8 DEV is the only database

`.env.phase2c` targets `outuocpsotiozkpyksex` and every Phase 2C/3 script refuses any other project
(`assertDevTarget`, `ALLOWED_DEV_REFS`). Phase 4 keeps that guard.

---

## 2. Existing functionality to reuse

| Reuse | How |
|---|---|
| Organisations, contacts, leads, opportunities, business units | Linked by foreign key. No copies, no new person or company records |
| `write_audit_log` and `audit_logs` | Every activity RPC writes an audit entry, as in Phases 1–3 |
| Append-only history pattern | `activity_history` copies the opportunity-history triggers (no update, delete or truncate) |
| `is_staff()` / `is_admin()` and the one-read-policy RLS pattern | Same for every new table |
| `requireBusinessDevelopment`, `adminRouteRedirect`, nav config | New route added to the Business development group |
| `todayInKampala`, `formatDay`, `isOverdue` | Shared date helpers; extended with time formatting in Kampala |
| `loadTeam` | Owner and assignee pickers |
| Priority vocabulary from `tasks` | `low`, `normal`, `high`, `urgent` |
| Dedupe-key pattern from `action_items` | Unique key on in-app notices |
| `sendEmail` (Resend, explicit outcome) and fail-closed cron routes | Only if the optional staff digest is approved (A10) |
| Phase 3 UI pieces | Table layout, status tabs, filters, chips, dialogs, history list |
| Phase 2C/3 DEV tooling | Snapshot, guarded runner, verify-only probes, real-account access check |

Not reused: `tasks` and `action_items` (section 1.3).

---

## 3. Proposed activity and follow-up data model (new)

### 3.1 One entity or two? (A1)

| | **One entity: a follow-up is a planned activity** (recommended) | Two entities: `activities` and `follow_ups` |
|---|---|---|
| Recording "call the GM Friday", then the call | One record: planned → completed with outcome | A follow-up plus a separate activity, linked by hand or by rule |
| Timeline | One list, no duplicates | Must merge two tables and avoid showing the same event twice |
| Permissions, history, audit | One set | Two sets to keep identical |
| Constraints | More conditional (a planned item needs a due date, a logged one needs when it happened) | Each table simpler |
| Reporting later | "Planned vs done" is one query | Joins |
| Risk | A note and a follow-up share a table, so a note must never look overdue (enforced by kind and status) | Duplicate entry and drift between the two |

**Recommendation: one entity.** An *activity* is either:

- **logged**: something that happened (call, meeting, email, note, other). Created as `completed`, with when it
  happened; or
- **planned**: something someone has committed to do (a *follow-up*). Created as `planned`, with an owner and a due
  date, then completed (with outcome), rescheduled or cancelled.

Completing a follow-up turns it into the historical record of the interaction. "Complete and schedule the next one"
creates a second, linked activity (`follows_activity_id`), never an edit of the first.

### 3.2 Linked records (A2, A3)

One activity can concern several records. A meeting may cover both opportunities created from a two-business lead,
and may involve two contacts. The proposed design:

- `activities.organization_id`: the single organisation the activity is about. Required, **except** for an activity
  linked to a lead that has no organisation yet (Phase 2 allows such leads).
- `activity_links`: one row per linked contact, lead or opportunity. Each row has typed, nullable foreign keys, with a
  CHECK that exactly one is set. This gives real referential integrity, unlike a generic `(entity_type, entity_id)`
  pair.
- Consistency rules, enforced by a trigger: every linked contact, lead and opportunity must belong to the activity's
  organisation. One activity never spans two organisations.
- Business: `activities.business` (nullable, `business_units.code`). It defaults to the linked opportunity's business
  and stays empty when the activity concerns several businesses.

### 3.3 Proposed tables

#### `activities`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `reference` | text unique | `ACT-YYYY-NNNN`, through `document_counters` (as leads and opportunities) |
| `kind` | text | `call`, `meeting`, `email`, `note`, `task`, `other` |
| `direction` | text null | `inbound` / `outbound`; only for `call` and `email` (A17) |
| `status` | text | `planned`, `completed`, `cancelled` |
| `subject` | text | 3–200 characters |
| `details` | text null | notes or agenda; `check_no_secrets_in_text` as elsewhere |
| `organization_id` | uuid null → organizations RESTRICT | see 3.2 |
| `business` | text null → business_units | |
| `owner_id` | uuid → profiles RESTRICT | responsible person; must be admin or staff |
| `priority` | text | `low`, `normal`, `high`, `urgent`; default `normal` |
| `due_on` | date null | Kampala calendar date; required when `planned` |
| `due_time` | time null | optional Kampala wall-clock time; no time means "by end of day" |
| `due_at` | timestamptz null | the moment it becomes overdue, set by the RPC from `due_on` + `due_time` (or 23:59:59) in Africa/Kampala; used for sorting and reminders |
| `starts_at` / `ends_at` | timestamptz null | meetings and calls with a set time |
| `occurred_at` | timestamptz null | when a logged activity happened; required when `completed`; not in the future |
| `outcome` | text null | what happened; required to complete a `call` or `meeting` (A16) |
| `completed_at`, `completed_by` | | |
| `cancelled_at`, `cancelled_by`, `cancel_reason` | | reason 5+ characters, required |
| `reschedule_count` | int default 0 | |
| `follows_activity_id` | uuid null → activities RESTRICT | the follow-up this one continues from |
| `archived_at`, `archived_by`, `archive_reason` | | admin only, for records entered by mistake (A4) |
| `created_by`, `updated_by`, `created_at`, `updated_at` | | |

Constraints (CHECK):
- `planned` ⇒ `due_on` set and nothing completed or cancelled;
- `completed` ⇒ `completed_at` and `occurred_at` set;
- `cancelled` ⇒ `cancel_reason` set;
- `note` is never `planned` (a note is a record, not a commitment);
- `direction` only for `call` and `email`;
- `ends_at >= starts_at`.

Indexes: `(owner_id, status, due_at)`, `(organization_id, occurred_at)`, `(status, due_at)` where planned,
`(follows_activity_id)`, `(created_at)`.

#### `activity_links`

| Column | Notes |
|---|---|
| `id` uuid PK, `activity_id` → activities RESTRICT | |
| `contact_id` → organization_contacts RESTRICT, null | |
| `sales_lead_id` → sales_leads RESTRICT, null | |
| `opportunity_id` → opportunities RESTRICT, null | |
| `created_by`, `created_at` | |

CHECK exactly one of the three is set. Unique per activity and target. Indexes on each foreign key, for the
timelines.

#### `activity_history` (append-only)

Columns: `id`, `activity_id`, `event`, `from_status`/`to_status`, `from_owner`/`to_owner`, `from_due_at`/`to_due_at`,
`link_kind` + `link_id` (link added or removed), `reason`, `note`, `changes jsonb` (fields edited, old and new
values), `actor_id`, `created_at`.

Events: `created`, `updated`, `assigned`, `rescheduled`, `completed`, `cancelled`, `reopened`, `link_added`,
`link_removed`, `archived`. It uses the same append-only triggers as `opportunity_history`.

#### Notifications: see section 4

`activity_notices` and `staff_notification_preferences`, plus `notification_deliveries` only if the digest is
approved.

### 3.4 Follow-up rules

| Action | Rule |
|---|---|
| Create follow-up | Owner (default: the creator), due date required; time and priority optional |
| Reschedule | New due date and time; note optional; `reschedule_count` + 1; history keeps old and new values. Rescheduling never changes a completed or cancelled activity |
| Complete | Outcome (required for call and meeting); `occurred_at` defaults to now and cannot be in the future. Optional "schedule the next follow-up" in the same dialog, which creates a new linked activity |
| Cancel | Reason required (5+ characters). Stays visible as cancelled |
| Reopen | A completed or cancelled activity back to planned with a new due date and a reason (A7) |
| Archive | Admin only, with reason. Hidden from default views, never deleted, still in history and audit |
| Delete | **Never.** No DELETE grant, and an append-only guard on history |

Personal and team accountability:
- every planned activity has exactly one owner;
- the creator and the owner are both recorded;
- team views show everyone's items;
- overdue items stay with their owner until completed, rescheduled, cancelled or reassigned.

### 3.5 Traceability when records change

- Links are `ON DELETE RESTRICT`, and leads, opportunities, organisations and contacts are archived, not deleted.
  An activity therefore always resolves to its records.
- An opportunity moving stage, or being won, lost or closed, **does not touch its activities**. Open follow-ups on a
  closed opportunity stay open and are flagged (section 9).
- Archived organisations, contacts and leads keep their activities. New activities cannot be linked to an archived
  record; existing ones can still be completed, rescheduled or cancelled.

---

## 4. Proposed reminder and notification architecture (new)

Restrictions honoured: no email to prospects or clients, no uncontrolled background jobs, no duplicates, delivery
recorded, Kampala time.

### 4.1 Layer 1: derived reminders (no job, no stored rows)

"Due today", "overdue" and "upcoming (next 7 days)" are **computed when a page loads** from `activities.due_at` and
`todayInKampala()`. They appear in:

- the Activities workspace;
- a count next to "Activities" in the navigation: my overdue plus due today, as plain text, not a red badge storm;
- a short "Your follow-ups" line on the admin dashboard, if approved (A15).

There is nothing to send, so there is nothing to duplicate, and no scheduler is needed.

### 4.2 Layer 2: in-app notices (stored, written in the same transaction as the change)

`activity_notices`: one row per person told about something **another person did** to their work:

| Event | Recipient |
|---|---|
| Assigned to you (by someone else) | new owner |
| Your follow-up was rescheduled, completed or cancelled by someone else | owner |
| A follow-up you created was completed by its owner | creator, if different |

Columns:

| Column | Notes |
|---|---|
| `id` | |
| `recipient_id` | → profiles |
| `activity_id` | |
| `event` | |
| `actor_id` | |
| `created_at` | |
| `read_at` | |
| `dedupe_key` | unique; `event:activity:history_id`, so a retried RPC cannot create a second notice |

Rules:
- RLS lets a user read only rows where `recipient_id = auth.uid()` and `is_staff()`. Admins see only their own
  notices, because notices are personal.
- `mark_activity_notices_read(ids)` is the only write.
- Nobody is notified about their own actions.

### 4.3 Layer 3 (optional, A10): a daily staff email digest

Only if approved, and only to **internal staff**:

- **Route:** `/api/internal/activities/digest`. It copies the existing cron routes: `CRON_SECRET` bearer, fails
  closed, takes no identifiers.
- **Schedule:** one new daily `vercel.json` cron at 03:00 UTC (06:00 Kampala). It works on any Vercel plan.
- **Content per user:** overdue, due today, and new notices since the last digest. Subject lines and links only; no
  prospect contact details in the email body.
- **Duplicates:** `notification_deliveries` is unique on (`recipient_id`, `kind`, `digest_date`). The route claims
  the row first (`INSERT … ON CONFLICT DO NOTHING`) and only sends if it inserted. It records `sent`, `skipped`
  (email not configured, or the user opted out) or `failed` with the error code. A rerun on the same day sends
  nothing.
- **Preferences:** `staff_notification_preferences` (`user_id` PK, `digest_enabled` default **off**,
  `include_upcoming_days` 0–7, `updated_at`). It is edited by the user, or by an admin for anyone.
- **Data protection:** subjects of activities would pass through Resend, a third-party processor. This is already
  true for client project emails, but it is a new category of data (prospects), so it needs explicit approval.

Real-time reminders, such as "15 minutes before a meeting", would need a more frequent scheduler and are **not
proposed**. Without a plan that allows more frequent crons, the honest options are a daily digest or a different
scheduler, either of which needs a separate decision.

### 4.4 Recommendation

Build layers 1 and 2 in Phase 4. Build layer 3 as a separate, final step only if A10 is approved, and switch it on
by adding the cron entry. The digest code can be tested on DEV by calling the route with the secret; nothing runs on
a schedule until a deployment includes the cron entry.

---

## 5. Activity timeline design (new)

### 5.1 Where it appears and what it includes

| Page | Shows activities |
|---|---|
| Organisation | directly on the organisation, **plus** those linked to its contacts, leads and opportunities, **plus** those of organisations merged into it (read time, see 8.4) |
| Contact | linked to the contact (A12: the contact page is new) |
| Lead | linked to the lead, plus those linked to its opportunities, labelled with the opportunity |
| Opportunity | linked to the opportunity |

Each activity is one row in `activities`. Pages select **distinct activity ids**, so an activity linked to an
organisation, a contact and two opportunities appears **once** on the organisation page, with chips naming the
linked records.

### 5.2 Layout

- **Planned**, at the top, ordered by due date. Overdue items are labelled "Overdue" in text.
- **History**: completed and cancelled, newest first, by `occurred_at` (or `cancelled_at`). Kind, subject, outcome,
  who, when in Kampala time, and chips for links. Cancelled rows show their reason.
- "Show more" pagination (25 at a time). Archived (mistaken) activities are hidden, with an admin-only "show
  archived" toggle.

### 5.3 Opportunity history stays separate (A13)

The opportunity page keeps its existing **History** section, which is append-only and unchanged. It gains an
**Activities** section beside it. The two are linked by context, not merged in storage.

A combined "everything that happened" view can later be built **at display time** by reading both tables, with no
change to `opportunity_history`. It is not part of Phase 4. There is no compelling reason to change the existing
mechanism, so it is not changed.

---

## 6. Staff workspace design (new)

Route **`/admin/activities`**, navigation **Business development → Activities**, for admin and staff only (A15).
It is one page with tabs and a table, in the same style as the pipeline list. It is not a dashboard.

| Tab | Contents |
|---|---|
| **My follow-ups** (default) | My planned items, grouped as Overdue, Due today, Upcoming (7 days), Later |
| **My activities** | Everything I own or created, all statuses |
| **Team** | Everyone's planned items, same grouping, with an Owner column |
| **Completed** | Completed and cancelled, newest first |
| **Notices** | My in-app notices, with "mark read" |

**Filters:**
- business;
- kind;
- owner ("me", a person, or unassigned is not possible: every activity has an owner);
- status;
- due or occurred date range (Kampala dates);
- organisation;
- opportunity;
- priority;
- search on subject.

**Actions:**
- **Log activity** and **Schedule follow-up**, also available from the organisation, contact, lead and opportunity
  pages, where they prefill the links;
- Complete, Reschedule and Cancel on each row;
- an activity page `/admin/activities/[id]` with details, links, the chain of follow-ups and history.

Mobile: the table collapses to rows as in the pipeline list. Dialogs are full width.

---

## 7. Permission matrix (proposed, A6)

| Action | Admin | Staff | Finance | Client |
|---|---|---|---|---|
| See the workspace, timelines, any activity | yes | yes (all, for team visibility) | **no**: route redirect, RLS returns nothing, RPCs 42501 | **no** |
| Create (log or schedule) | yes | yes | no | no |
| Assign an owner when creating | anyone (admin or staff) | anyone (admin or staff) | no | no |
| Edit subject, details, links, priority | any | own: created by or owned by them | no | no |
| Reschedule | any | owned by them | no | no |
| Complete | any | owned by them | no | no |
| Cancel | any | owned by them, or created by them while still planned | no | no |
| Claim an unowned item | n/a (always owned) | n/a | | |
| Hand over to someone else | any | only items they own | no | no |
| Take an item owned by someone else | yes (reassign) | **no** | no | no |
| Reopen completed or cancelled | yes | owned by them (A7) | no | no |
| Archive a mistaken record | yes, with reason | **no** | no | no |
| Read notices | own | own | no | no |
| Digest preferences (if A10) | own and anyone's | own | no | no |

The brief asked about six staff questions. The answers:
- **Create activities:** yes.
- **Edit their own:** yes.
- **Edit those assigned to them:** yes.
- **View team activities:** yes.
- **Reassign:** only their own, handing them over; they cannot take someone else's.
- **Complete one created by someone else:** yes if they own it, no otherwise.

This mirrors Phase 3, where staff claim but only admins reassign, and adds hand-over because follow-ups are routinely
delegated.

**Enforcement:**
- RPC role checks: `is_staff()`, plus owner and creator tests inside the function.
- RLS `is_staff()` for reading.
- No direct table writes.
- Route guards.

The UI hides buttons only as a convenience.

---

## 8. Audit and data-integrity rules (proposed)

### 8.1 Two records of every change (A5)

1. **`activity_history`**, append-only, shown on the activity page. It records every meaningful change: create,
   edit (fields with old and new values), assign, reschedule, complete, cancel, reopen, link added or removed,
   archive.
2. **`audit_logs`**, through `write_audit_log`, with actions `activity.created`, `.updated`, `.assigned`,
   `.rescheduled`, `.completed`, `.cancelled`, `.reopened`, `.links_changed`, `.archived`, and
   `activity_notice.read` (count only).

This is the same pair Phases 2 and 3 use. An audit table alone would not give a readable, per-activity history in
the UI.

### 8.2 Integrity rules

- No DELETE on any Phase 4 table, for any role.
- History is append-only: triggers refuse UPDATE, DELETE and TRUNCATE.
- All foreign keys are `ON DELETE RESTRICT`. **No cascading deletes.**
- `created_by`, `created_at` and `reference` cannot change (guard trigger, as for opportunities).
- Links must match the activity's organisation (trigger).
- An activity on a lead with no organisation gets that organisation when it is set. No backfill is needed, because
  the organisation timeline also reads activities through the lead's links (5.1).
- A completed activity cannot be rescheduled; a cancelled one cannot be completed. Reopen is the only way back,
  with a reason.
- `occurred_at` and `completed_at` are never in the future, judged in Kampala time.
- Phase 4 makes no change to any Phase 1–3 table or function, except reading from them.

### 8.3 Archived records

- Activities on archived organisations, contacts or leads stay visible on those pages.
- New links to archived records are refused.
- Archiving an organisation, contact or lead never changes its activities.

### 8.4 Merged organisations (A14)

Phase 4 **does not change `merge_organizations`**. Instead, the organisation timeline reads activities of
organisations whose `merged_into_id` points to this one, so nothing is lost after a merge. Contacts that moved still
show their activities on the contact page through `activity_links`.

The pre-existing gap described in 1.7 (leads and opportunities left on the merged source) should be fixed separately,
in its own reviewed change to `merge_organizations`. The Phase 4 consistency trigger checks links only when an
activity is saved, so it never blocks a merge.

---

## 9. Opportunity integration (proposed)

| Scenario | Behaviour |
|---|---|
| Discovery call | From the opportunity: **Log activity** → Call, outcome. Linked to the opportunity; organisation and contact prefilled |
| Meeting after proposal submitted | **Schedule follow-up** → Meeting, date, time, contacts |
| Negotiation discussion | Log a Meeting or Call with outcome |
| Client asks for more information | Schedule a Task follow-up with a due date |
| Outcome of a meeting | Complete the planned meeting with its outcome; optionally schedule the next follow-up |
| Next follow-up on the opportunity page | Header line "Next follow-up: <subject>, <due> (<owner>)" from the earliest planned activity |
| Latest interaction on the pipeline list | Optional column "Last interaction" (date and kind), from the latest completed activity; also "Next follow-up" (A16) |

### 9.1 What is never automatic

- Completing an activity **never changes an opportunity's stage**, value or outcome, or the lead's status.
- Activity outcomes are free text written by a person. Nothing is inferred about client commitments.
- Closing an opportunity (won, lost, closed) **does not cancel** its open follow-ups. Instead the opportunity page
  shows "2 open follow-ups on a closed opportunity" with a link, so a person decides.

### 9.2 Next action fields versus follow-ups (A8)

Leads and opportunities already have `next_action` and `next_action_on`, which are **entry criteria** (qualification,
and Discovery onwards). Options:

1. **Keep both, linked by an explicit choice** (recommended). When scheduling a follow-up from a lead or
   opportunity, a checkbox "Also make this the next action" copies subject and date through the existing RPCs, so
   history and audit stay correct. It is ticked by default when the next action is empty or in the past. If the next
   action date is past while a later follow-up exists, the page says so.
2. Derive the next action from follow-ups automatically. This changes Phase 2/3 entry criteria and writes to leads or
   opportunities as a side effect. Not recommended.
3. Keep them independent. Simple, but staff would keep two to-do lists.

---

## 10. Proposed migrations and rollback plan

These are the next free numbers, verified against `supabase/migrations/` (latest 059) and DEV.

| # | File | Contents | Rollback |
|---|---|---|---|
| 060 | `060_activities.sql` | `activities`, `activity_links`, `activity_history`; constraints, indexes, `ACT` counter kind, guard/consistency/append-only triggers, RLS (`is_staff()` read only), grants (SELECT to authenticated; nothing to anon) | `down/060_activities.down.sql`: drops the three tables, triggers, functions and counter row; refuses if `activities` has rows unless an explicit confirmation is given (DEV runner flag) |
| 061 | `061_activity_notices.sql` | `activity_notices` (unique `dedupe_key`, recipient-only read), `staff_notification_preferences`; RLS and grants. Tables only, so that 062's functions can write notices in the same transaction as the change | `down/061_…down.sql`: drops both tables |
| 062 | `062_activity_functions.sql` | All RPCs below, including `mark_activity_notices_read` and `save_notification_preferences`; internal helpers revoked from users; history, audit and notice writes | `down/062_…down.sql`: drops the functions only |
| 063 | `063_notification_deliveries.sql` (**only if A10**) | `notification_deliveries` (unique `recipient_id, kind, digest_date`; status `claimed/sent/skipped/failed`; error code); `claim_digest_delivery` for the service role only | drops the table and function |

**Proposed RPCs** (`SECURITY DEFINER`, `SET search_path = public`, EXECUTE to authenticated, revoked from PUBLIC and
anon):

- `save_activity(p_id, p jsonb)`: create (logged or planned) or edit details;
- `set_activity_links(p_id, p jsonb)`;
- `assign_activity(p_id, p_owner, p_note)`;
- `reschedule_activity(p_id, p_due_on, p_due_time, p_note)`;
- `complete_activity(p_id, p jsonb)`: outcome, `occurred_at`, optional next follow-up created atomically;
- `cancel_activity(p_id, p_reason)`;
- `reopen_activity(p_id, p_due_on, p_due_time, p_reason)`;
- `archive_activity(p_id, p_reason)` (admin);
- `mark_activity_notices_read(p_ids uuid[])`;
- `save_notification_preferences(p_user, p jsonb)`.

**Read helpers:** a `security_invoker` view `activity_timeline_rows`, or plain RLS queries from the server, for
"distinct activities for organisation, contact, lead or opportunity", including merged sources. Both respect RLS, so
finance and client see nothing.

**DEV rollout** (same safeguards as Phase 3):
- a fresh snapshot of 6 hours or less;
- a guarded runner `apply-migrations-060-06x.mjs` that applies one migration at a time with object verification and
  fingerprints of existing tables;
- rolled-back probes with the 4 DEV roles;
- verify-only mode;
- a post-rollout snapshot diff;
- stop on any anomaly.

Production: never.

---

## 11. Testing strategy

### 11.1 Database tests (PGlite, real migrations)

| Area | Cases |
|---|---|
| Schema | tables, constraints, indexes, RLS on, one read policy, no write grants, no anon access |
| Create | logged activity per kind; planned follow-up; a note cannot be planned; due required when planned; `occurred_at` not in the future (Kampala boundary at 21:00–23:59 UTC); subject length; secrets check |
| Edit | fields changed with history `changes`; `created_by` and `reference` immutable |
| Links | contact, lead and opportunity links; exactly-one CHECK; links must share the organisation; archived target refused; lead without organisation allowed |
| Follow-up lifecycle | reschedule (count, history from/to); complete with outcome (required for call and meeting); complete-and-schedule-next is atomic and linked; cancel needs a reason; completed cannot be rescheduled; cancelled cannot be completed; reopen needs a reason and a due date |
| Permissions | staff own vs others' for each action; hand-over; staff cannot take another's item; admin reassign and archive; finance and client: 0 rows and 42501 on every RPC; anon nothing |
| History and audit | one history row and one audit row per change; history append-only (update, delete, truncate refused) |
| Notices | created only when someone else acts; never to self; dedupe key prevents a second notice on retry; recipient-only read; mark read |
| Timeline queries | org timeline includes contact, lead, opportunity and merged-source activities once each; lead timeline includes its opportunities' activities |
| Integration | completing never changes opportunity stage, value or outcome, or the lead's status; closing an opportunity leaves follow-ups open; "also make next action" goes through existing RPCs with their history |
| Integrity | no deletes; RESTRICT foreign keys; archiving organisation, contact or lead keeps activities |
| Time zone | due date with no time → overdue from 00:00 Kampala next day (21:00 UTC); with a time → overdue at that Kampala time; "today" in Kampala at 22:30 UTC |
| Digest (if A10) | claim once per user per day; rerun sends nothing; opted-out → `skipped`; no Resend key → `skipped`; failure recorded |
| Rollback | each down file restores the previous schema; 060 down refuses with data unless confirmed |
| Regression | Phase 1–3 suites unchanged and passing; Phase 1–3 down tests unwind 06x first |

### 11.2 Server-action tests

Each action against the real functions:
- role refusals mapped to friendly messages;
- validation errors;
- Kampala date and time parsing;
- the "also make next action" path;
- notice read.

### 11.3 Unit tests

Vocabulary matches the SQL; due-time computation; overdue and today grouping; filter parsing; formatting in Kampala.

### 11.4 Browser walkthrough (DEV, real accounts)

1. Log a call from an opportunity.
2. Schedule a meeting from a lead, with two contacts.
3. See both on the organisation, contact, lead and opportunity timelines, once each.
4. Assign to staff and see the staff member's notice.
5. Staff reschedule, then complete with outcome and schedule the next one.
6. Staff cannot take admin's item, but can hand over their own.
7. Cancel with a reason.
8. Admin reopen.
9. Admin archive a mistaken note.
10. Overdue and due-today grouping around midnight Kampala, using DEV data with past dates.
11. Win an opportunity: the stage is unaffected by activities, and open follow-ups are flagged.
12. "Also make next action".
13. Pipeline list "Last interaction" and "Next follow-up".
14. Mobile layout.
15. Finance and client are redirected from every route, and direct database access returns nothing (real-account
    script).
16. History and audit check.

### 11.5 Other checks

- Full suite, `tsc`, `next build`, the PDF trace test after the build, no secrets in client bundles.
- Lint is still unavailable until an ESLint configuration exists. That is pre-existing, and Phase 4 adds none.

---

## 12. Implementation sequence (after approval)

1. Environment check (branch, clean tree, DEV at 059, verify-only 36/36).
2. Migrations 060 (activities), 061 (notices), 062 (functions), and 063 if A10, with down files and database tests. Commit.
3. Vocabulary, validation, date helpers, server actions and tests. Commit.
4. Activities workspace, activity page, dialogs, timelines on the organisation, lead and opportunity pages, new
   contact page (if A12), navigation and route rules. Commit.
5. Opportunity and pipeline integration (next follow-up, last interaction, "also make next action", closed-opportunity
   flag). Commit.
6. Guarded DEV runner and probes. Commit. Snapshot, then apply one at a time, verify, snapshot diff.
7. Browser walkthrough and real-account access check. Commit fixes separately.
8. If A10 is approved: digest route, preferences UI and tests. Commit. Tested on DEV by calling the route; the cron
   entry is added only with explicit approval.
9. Documentation `CLIENT-ACQUISITION-PHASE-4.md` and final report. Stop for review.

---

## 13. Risks and unresolved questions

| Risk or question | Note |
|---|---|
| Vercel plan and cron frequency | Not verified; the plan assumes daily only. More frequent reminders need a different decision |
| Prospect data in emails (A10) | Third-party processor; off by default; needs approval |
| `next_action` duplication | Staff may see two to-do mechanisms; mitigated by A8 option 1 and the stale-next-action notice |
| Merge gap (1.7) | Pre-existing; Phase 4 avoids it at read time but does not fix it |
| UTC "today" in Phase 3 SQL checks | Pre-existing; Phase 4 uses Kampala explicitly; a separate fix is suggested |
| Timeline query cost | Organisation timelines union four paths; indexed foreign keys and pagination; fine at current volumes (tens of records) |
| Concurrency | As in Phase 3, PGlite tests are sequential. Complete or reschedule races rely on row locks (`FOR UPDATE`) in each RPC; real multi-connection tests are recommended but not proposed here |
| Branch length | Phases 1–3 (about 30 commits) are still unmerged on this branch. Phase 4 on the same branch makes review larger; consider reviewing or merging Phases 1–3 first, or a new branch from this one (A18) |
| No contact page | A12 decides whether Phase 4 adds a minimal one |
| Slow DEV round trips | As seen in Phase 3; affects the walkthrough's pace, not the design |
| Unverified assumptions | Meeting attendees are contacts only (internal attendees: owner plus mention in details). Recurring follow-ups are not proposed. Attachments are not proposed |

---

## 14. Explicit scope exclusions

Not part of Phase 4:
- email campaigns, bulk email and marketing automation;
- WhatsApp, SMS and any messaging gateway;
- Google or Microsoft calendar sync, and ICS invites;
- **any email to prospects or clients**;
- AI-generated communication and AI agents;
- recurring follow-ups, attachments on activities, and time tracking;
- automatic stage changes, outcome inference, and automatic cancellation of follow-ups;
- changes to `tasks`, `action_items`, `opportunity_history`, `merge_organizations` or any Phase 1–3 table;
- Phase 5 (supplier opportunities and tenders), Phase 6 (proposals and quotations), Phase 7 (dashboards and
  reporting), Phase 8 (AI assistant);
- ESLint configuration (pre-existing debt, separate change);
- production, push, merge, deploy.

---

## 15. Decisions requiring approval

| # | Decision | Recommendation |
|---|---|---|
| A1 | One entity (a follow-up is a planned activity) or two | **One entity** |
| A2 | Organisation on the activity, plus a typed link table for contacts, leads and opportunities (many per activity, same organisation) | **Yes** |
| A3 | Organisation required except for a lead that has none yet | **Yes** |
| A4 | No deletes; mistaken records archived by admin with a reason | **Yes** |
| A5 | Append-only `activity_history` plus `audit_logs` | **Yes** |
| A6 | Permission matrix in section 7 (staff edit and act on their own; hand over but not take; admin reassigns and archives; finance and client none) | **As proposed** |
| A7 | Who may reopen a completed or cancelled activity | **Owner or admin, with reason** (lower stakes than reopening an opportunity, which stays admin only) |
| A8 | Next action fields versus follow-ups | **Option 1**: keep both; explicit "also make this the next action" |
| A9 | Open follow-ups when an opportunity closes | **Leave open and flag**; never auto-cancel |
| A10 | Daily staff email digest (internal only, off by default, one cron at 06:00 Kampala, delivery recorded) | **Defer to a separate approval**; build layers 1–2 now |
| A11 | In-app notices for assigned, rescheduled, completed or cancelled by someone else | **Yes** |
| A12 | Add a minimal contact page `/admin/contacts/[id]` (details plus timeline) | **Yes** |
| A13 | Opportunity history and activities in separate sections (no change to opportunity history) | **Yes** |
| A14 | Merged organisations: include merged sources at read time; fix `merge_organizations` separately | **Yes** |
| A15 | Navigation "Business development → Activities" at `/admin/activities`; nav count of my overdue plus due today; optional dashboard line | **Yes** to route and count; dashboard line **no** for now |
| A16 | Outcome required to complete calls and meetings; "Last interaction" and "Next follow-up" columns on the pipeline list (and next follow-up on the lead list) | **Yes** |
| A17 | Optional inbound/outbound for calls and emails | **Yes**, optional |
| A18 | Continue on `portal/client-acquisition-phase-1` or review Phases 1–3 first | **Review Phases 1–3 first**, or branch Phase 4 from this branch so the reviews stay separate |
