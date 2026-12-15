# Client Acquisition: Phase 0 and Phase 1

Organisations, contacts and the link to existing client accounts. Built on the architecture in
`CLIENT-ACQUISITION-ARCHITECTURE.md`, with the decisions confirmed in its section G.2.

## Who can do what

| | Admin | Staff | Finance | Client |
|---|---|---|---|---|
| See Organisations and Contacts | Yes | Yes | No (redirected, RLS denies) | No |
| Add and edit organisations, contacts, Synergy business relationships | Yes | Yes | No | No |
| Archive or restore an organisation | Yes | No | No | No |
| Merge two organisations | Yes | No | No | No |
| Remove a Synergy business relationship | Yes | No | No | No |
| Link or unlink client accounts; backfill review screen | Yes | No | No | No |
| See an organisation's history (audit log) | Yes | No | No | No |

Staff work across all four Synergy businesses (decision G.2-2). Every rule is enforced three times: the route policy in
`lib/security/roles.ts` (middleware), the page (`requireBusinessDevelopment`), and the database (RLS plus a role check
inside each function). Tables are read-only to signed-in users; every write goes through an audited function.

## Migrations

Apply in order in the Supabase SQL editor. Each is additive; nothing existing is changed except one new nullable column
on `profiles`. Rollbacks are in `supabase/migrations/down/` (run in reverse order, after a backup).

| File | Purpose |
|---|---|
| `051_business_units.sql` | The four Synergy businesses as reference data (`concepts_hub`, `capture_films`, `creative_hub`, `academy`). |
| `052_organisations_and_contacts.sql` | `organizations` (companies and individuals, `kind`), `organization_businesses` (relationship per Synergy business), `organization_contacts`; nullable `profiles.organization_id` that only an admin can change; name, website and phone normalisation used for duplicate detection; RLS. |
| `053_organisation_functions.sql` | Audited functions: save, archive, duplicate search, business relationships, contacts, linking client accounts, the backfill candidates list, and merging. |

## Data protection

- No client account is linked, merged or created automatically. The backfill screen only suggests; an admin confirms each link.
- Linking a client account to an organisation never creates a sign-in account and changes nothing else about the
  account, its projects, agreements or invoices. Prospects never get portal accounts.
- Merging is admin-only, needs a reason, keeps the merged record (archived, pointing at the kept one) and writes the
  source snapshot to the audit log.
- Contact audit entries record which fields changed, never the personal values.
- A website can belong to one active organisation only. Similar names, phone numbers and email domains are warnings
  that must be confirmed before saving.
- Finance tables are untouched.

## Walkthrough

1. **Navigation.** Under Customers and contacts: Organisations, Contacts, Client accounts (formerly Clients). A Business
   development group shows a note that the pipeline arrives in later phases. Finance sees neither.
2. **Organisations** (`/admin/organisations`). Table of organisations with their relationship, Synergy businesses,
   contact count and research status. Search plus filters for relationship, business and sector; archived list behind
   a link. Admins see "Link client accounts (N)" when existing accounts are unlinked.
3. **Add organisation.** A dialog in sections: identity (organisation or individual, name, sector, type), location,
   online presence (website and social links), relationship (status, lead source, research status, owner) and notes.
   If the name, website, phone or email looks like an existing record, the dialog lists the matches with the reason
   ("Same name", "Email matches their website"...) with links to them, and offers "Back to the form" or "Create a separate organisation" ("Save anyway" when editing).
4. **Organisation page** (`/admin/organisations/[id]`). Status marks; a possible-duplicates notice; Overview; Synergy
   businesses (status and account owner per business); Contacts (add, edit, archive, restore); Client accounts
   (linked portal accounts, admin link and unlink); merged records; History for admins. Header: Edit, and for admins
   Merge into… and Archive or Restore.
5. **Contacts** (`/admin/contacts`). Everyone at active organisations, searchable, filter by role; add a contact by
   choosing the organisation.
6. **Link client accounts** (`/admin/organisations/client-links`, admin only). Unlinked client accounts grouped by
   company name. Each group: tick the accounts, then "Link to <suggested organisation>" (with the reason it was
   suggested), choose another organisation, or "Create a new organisation" (duplicate review applies).
7. **Client account page.** Admin and staff see an Organisation row linking to it, or "Not linked yet".

## Tests

- `tests/organisations-db.test.mjs`: the migrations in PGlite: permissions, audit, duplicates, linking, merge, backfill, rollbacks.
- `tests/organisations-actions.test.mjs`: the server actions against the real functions.
- `tests/organisations-unit.test.ts`: code and SQL lists stay in step, validation, role and route policy.
- `tests/workspace-nav.test.ts`: navigation updated for the new group and labels.
