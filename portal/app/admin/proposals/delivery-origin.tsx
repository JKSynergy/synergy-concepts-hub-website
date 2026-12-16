// A read-only line on project and agreement pages: "From PRO-… Rev n (OPP-…)" (plan §12).
// Finance reads accepted proposals only (R18): it sees the reference and the accepted version's
// PDF, but no link to the proposal or opportunity pages, which finance cannot open.
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";

export default async function DeliveryOrigin({ supabase, table, id, canOpenPages }: {
  supabase: SupabaseClient; table: "projects" | "service_agreements"; id: string; canOpenPages: boolean;
}) {
  const { data: rec } = await supabase.from(table).select("proposal_id, opportunity_id").eq("id", id).maybeSingle();
  if (!rec?.proposal_id && !rec?.opportunity_id) return null;
  const [{ data: p }, { data: o }] = await Promise.all([
    rec.proposal_id ? supabase.from("proposals").select("id, reference, accepted_version").eq("id", rec.proposal_id).maybeSingle() : Promise.resolve({ data: null }),
    rec.opportunity_id && canOpenPages ? supabase.from("opportunities").select("id, reference").eq("id", rec.opportunity_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (!p && !o) return null;
  return (
    <div className="ux-notice">
      From{" "}
      {p ? (canOpenPages ? <Link href={`/admin/proposals/${p.id}`}>{p.reference}</Link> : <b>{p.reference}</b>) : null}
      {p?.accepted_version ? <> Rev {p.accepted_version} (<a href={`/api/proposals/${p.id}/pdf?version=${p.accepted_version}`}>accepted PDF</a>)</> : null}
      {o ? <> · opportunity <Link href={`/admin/pipeline/${o.id}`}>{o.reference}</Link></> : null}
      . This link was set by the handover and cannot change.
    </div>
  );
}
