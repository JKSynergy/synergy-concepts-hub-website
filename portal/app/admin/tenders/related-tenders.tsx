// Read-only tender list for the organisation, contact, lead and opportunity pages (plan §14).
// Showing a tender here never changes the record it is shown on.
import Link from "next/link";
import type { ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Section, StatusMark } from "@/components/ux/primitives";
import { statusLabel, typeLabel, PRE_SUBMISSION } from "@/lib/tenders/vocab";
import { deadlineState, formatDay } from "@/lib/tenders/dates";
import { STATUS_TONE } from "./tenders-table";

type Column = "organization_id" | "contact_id" | "origin_lead_id" | "related_opportunity_id";

export default async function RelatedTenders({ supabase, column, ids, title = "Tenders and RFQs", empty, aside, showIssuer }: {
  supabase: SupabaseClient; column: Column; ids: string[]; title?: string; empty?: string; aside?: ReactNode; showIssuer?: boolean;
}) {
  const { data } = ids.length
    ? await supabase.from("tenders")
        .select("id, reference, title, tender_type, status, submission_deadline_at, registration_valid_until, organization_id, archived_at, organizations(name)")
        .in(column, ids).is("archived_at", null).order("created_at", { ascending: false }).limit(100)
    : { data: [] };
  const rows = (data ?? []) as unknown as {
    id: string; reference: string; title: string; tender_type: string; status: string; submission_deadline_at: string | null;
    registration_valid_until: string | null; organization_id: string; organizations: { name: string } | null;
  }[];
  if (!rows.length && !empty && !aside) return null;
  const now = new Date();
  const registered = rows.filter((r) => r.tender_type === "supplier_registration" && r.status === "awarded" && r.registration_valid_until)
    .sort((a, b) => String(b.registration_valid_until).localeCompare(String(a.registration_valid_until)))[0];
  return (
    <Section title={`${title}${rows.length ? ` (${rows.length})` : ""}`} aside={aside}>
      {registered && column === "organization_id" ? (
        <p style={{ margin: "0 0 8px" }}>Registered supplier until <b>{formatDay(registered.registration_valid_until)}</b> ({registered.reference}).</p>
      ) : null}
      {rows.length === 0 ? <p className="ux-muted" style={{ margin: 0 }}>{empty}</p> : (
        <div>
          {rows.map((r) => {
            const d = PRE_SUBMISSION.has(r.status) ? deadlineState(r.submission_deadline_at, "Submission", now) : null;
            return (
              <div key={r.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  <Link href={`/admin/tenders/${r.id}`}>{r.reference} · {r.title}</Link>
                  <small>{typeLabel(r.tender_type)}{showIssuer && r.organizations ? ` · ${r.organizations.name}` : ""}{d ? ` · ${d.text}` : ""}</small>
                </span>
                <span className="ux-row-end"><StatusMark tone={STATUS_TONE(r.status)}>{statusLabel(r.status)}</StatusMark></span>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
