// Proposals for an opportunity, tender or organisation page (plan §12). Showing them never
// changes the record they are shown on. "Add proposal" appears only where the caller may add one.
import type { SupabaseClient } from "@supabase/supabase-js";
import { Section } from "@/components/ux/primitives";
import type { createClient } from "@/lib/supabase/server";
import { loadTeam } from "@/lib/organisations/access";
import { addDays, todayInKampala } from "@/lib/tenders/dates";
import { DEFAULT_VALID_DAYS } from "@/lib/proposals/vocab";
import { loadProposals } from "./data";
import { ProposalList } from "./proposals-table";
import { AddProposalButton } from "./proposal-editors";

type Supa = Awaited<ReturnType<typeof createClient>>;

export default async function RelatedProposals({ supabase, by, canAdd, defaultCurrency = "UGX", title = "Proposals and quotations", empty }: {
  supabase: SupabaseClient | Supa;
  by: { opportunity?: string; tender?: string; organisation?: string };
  /** Shows "Add proposal" (opportunity or tender pages only). */
  canAdd?: boolean;
  defaultCurrency?: string | null;
  title?: string;
  empty?: string;
}) {
  const s = supabase as Supa;
  const people = await loadTeam(s);
  const rows = await loadProposals(s, people, by);
  const addable = canAdd && (by.opportunity || by.tender);
  if (!rows.length && !addable && !empty) return null;
  const today = todayInKampala();
  const { data: packages } = addable
    ? await s.from("service_packages").select("id, name, currency").is("archived_at", null).order("name")
    : { data: [] as { id: string; name: string; currency: string }[] };
  return (
    <Section title={`${title}${rows.length ? ` (${rows.length})` : ""}`} aside={addable ? (
      <AddProposalButton opportunityId={by.opportunity ?? null} tenderId={by.tender ?? null}
        defaultCurrency={defaultCurrency === "USD" ? "USD" : "UGX"} defaultValidUntil={addDays(today, DEFAULT_VALID_DAYS)}
        packages={(packages ?? []) as { id: string; name: string; currency: string }[]} />
    ) : undefined}>
      {rows.length === 0 ? <p className="ux-muted" style={{ margin: 0 }}>{empty ?? "No proposals yet."}</p>
        : <ProposalList rows={rows} today={today} compact={Boolean(by.opportunity || by.tender)} />}
    </Section>
  );
}
