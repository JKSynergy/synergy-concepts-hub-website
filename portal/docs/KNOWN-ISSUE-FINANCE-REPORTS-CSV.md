# Known issue: Finance Reports CSV has no formula-injection protection

**Status:** open, accepted exception (owner, Phase 7 review, 16 Dec 2026). Outside Phase 7's scope; not changed by it.

## Where

`app/admin/reports/page.tsx` (`/admin/reports`, finance and administrators):

- `csvEscape()` quotes values but does not neutralise a leading `=`, `+`, `-`, `@`, tab or carriage return;
- "Export all invoices (CSV)" (invoice number, status, totals, dates, client name);
- "Export all bookings (CSV)" (booking title, type, status, date, client name).

## Risk

Client names and booking titles can be typed by clients or staff. A value such as `=HYPERLINK(...)` would run as a
formula when the file is opened in Excel or Google Sheets. The exports are not audited either; they are built in the
page and downloaded as a `data:` link.

## Suggested fix (for a later, separately approved change)

Use `csvCell` / `toCsv` from `lib/insights/csv.ts` (Phase 7), which prefix such cells with `'`, keep numbers as
numbers, quote correctly and add a BOM. Optionally move the exports to an authenticated, audited route like
`/api/reports/insights/[section]`.

## Not affected

Phase 7's business development exports (`/api/reports/insights/...`) already have this protection and are audited.
