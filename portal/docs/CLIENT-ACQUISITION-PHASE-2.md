# Client Acquisition: Phase 2, Lead Qualification

A sales lead is a possible piece of work for one or more of the four Synergy businesses. Staff record it, assess it
against six criteria, and decide whether to qualify it, put it on hold or disqualify it. Built on
`CLIENT-ACQUISITION-PHASE-2-PLAN.md` with decisions D1 to D4 as approved.

Qualifying a lead never marks it won and never creates a client or portal account. Qualified leads become the input
to the sales pipeline in Phase 3 (planned: `opportunities.sales_lead_id UNIQUE`).

## Who can do what

| | Admin | Staff | Finance | Client |
|---|---|---|---|---|
| See Lead qualification and lead pages | Yes | Yes | No (redirected, RLS denies) | No |
| Record, edit, assess, qualify, hold, disqualify, reopen | Yes | Yes | No (42501) | No (42501) |
| Qualify a website enquiry | Yes | Yes | No | No |
| Archive or restore a lead (never deleted) | Yes | No (42501) | No | No |
| Create a client account from an enquiry (`convertLead`) | Yes | No | No | No |
| Delete a website enquiry | No | No | No | No |

The rules are enforced in the route policy (`lib/security/roles.ts`), the page (`requireBusinessDevelopment`) and the
database. The tables are read-only to signed-in users (RLS: `is_staff()` only). Every write goes through an audited
SECURITY DEFINER function that checks the role itself.

## Screens

- **Lead qualification** (`/admin/qualification`, under Business development). Status tabs with counts; search by
  reference, lead, organisation or contact; filters for business, owner, source and fit; and an overdue next action
  filter. Each row shows its owner and next action. Administrators can show archived leads.
- **Lead page** (`/admin/qualification/[id]`). Next action band; what is still needed to qualify; organisation and
  contact; the original website enquiry (read only); Synergy businesses and services; needs; budget and timing;
  decision; fit assessment with explanation and optional override; source and verification; notes; history.
- **Website enquiries** (`/admin/leads`). *Convert to client* is replaced by **Qualify**, which opens the
  enquiry's lead, creating it the first time. Pressing it again opens the same lead. The row then links to the lead.
  *Mark contacted* and *Archive* are unchanged.
- **Organisation page.** A Leads section lists the organisation's leads, with status, owner and next action, and
  offers New lead with the organisation already chosen.

## Statuses

New → Under assessment, Awaiting information (needs a next action), Qualified, On hold (reason required),
Disqualified (reason required). A disqualified lead can only be reopened to Under assessment, with a note. Every
change is written to the append-only history with who, when, reason and note.

**Qualified requires** (checked by the database, not only the screen):

- an organisation;
- at least one Synergy business, exactly one of them primary;
- needs;
- an owner;
- a next action and a date;
- Need and Service fit assessed;
- externally sourced or AI-suggested information checked by a person.

Budget, timing and the decision maker may stay unknown.

## Fit assessment (D1)

Six criteria: Need, Service fit, Budget, Timing, Access, Value. Each is rated Strong, Partial, Weak or Not yet known.
The band follows four written rules, in order. There is no score and there are no weights:

1. **Weak fit** if Need or Service fit is Weak, or three or more criteria are Weak.
2. **Not enough information** if fewer than three criteria are assessed.
3. **Strong fit** if four or more are Strong and none is Weak.
4. Otherwise **Possible fit**.

"Not yet known" is never counted against the prospect. A person may override the band with a written reason. The
computed band is kept and shown beside the override, and both the override and its removal are recorded in the
history.

## Migrations

Each file is one transaction. Rollbacks are in `supabase/migrations/down/` (run 056, 055, 054 in that order, after a
backup).

| File | Purpose |
|---|---|
| `054_sales_leads.sql` | `sales_leads`, `sales_lead_businesses`, `sales_lead_history` (append-only); `sales_lead_fit_band`; the qualification gate and status constraints; triggers checking contacts belong to the organisation, the owner is active staff, and exactly one primary business; read-only RLS for admin and staff. |
| `055_sales_lead_functions.sql` | Audited functions: save, start from an enquiry (idempotent), link an organisation (optionally adding the enquirer as a contact), businesses, status, fit, verification, archive (admin), the open-lead duplicate check and the qualification gaps. |
| `056_enquiry_safeguards.sql` | Removes the staff DELETE policy and DELETE/TRUNCATE privileges on `leads` (D3). No enquiry is deleted or changed. |

On DEV they are applied by `scripts/apply-migrations-054-056.mjs`, which requires a fresh, verified recovery snapshot.
It applies one migration per run (`--one`) in its own transaction and verifies the migration's objects before
committing. It also compares every existing table's columns, row count and content hash before and after, and rolls
back on any difference. Permission probes run in transactions that are rolled back. `--verify-only` re-runs the
checks without writing.

## Data protection

- Qualifying an enquiry copies no personal data into the lead and leaves the enquiry exactly as received. (The plan
  proposed marking it contacted; this was dropped so the enquiry stays unchanged.)
- Nothing is linked or merged automatically. Organisation suggestions are only matches on name, email or phone for a
  person to check. The enquirer becomes a contact only when the person ticks the option; an existing contact with the
  same email is reused.
- No sign-in or portal account is ever created by qualification.
- Possible duplicate open leads for the same organisation and business are shown before saving; the person decides.
- Audit entries record which fields changed, not the personal values.

## Not in this phase

Pipeline and opportunities, proposals, tenders, follow-up reminders and notifications, reporting, and any AI
assistance (Phase 3 onwards).
