import Link from "next/link";
import { EmptyState, PageHeader } from "@/components/ux/primitives";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { formatDay, todayInKampala } from "@/lib/sales-leads/dates";
import { OPEN_STAGES, allowedMoves } from "@/lib/pipeline/stages";
import { currentValue, formatMoney, formatTotals, totalsByCurrency } from "@/lib/pipeline/value";
import { loadOpportunities, loadTransitions } from "../data";
import { MoveButton } from "../opportunity-editors";
import BoardStagePicker from "./stage-picker";

const initials = (name: string | null) =>
  (name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";

/**
 * The nine open stages as columns. Each card has a Move button that opens the same
 * dialog and server action as the opportunity page (no drag and drop). Won, lost and
 * closed opportunities are reached from the summary links.
 */
export default async function PipelineBoardPage({
  searchParams,
}: {
  searchParams: Promise<{ business?: string; mine?: string; stage?: string }>;
}) {
  const { supabase, user } = await requireBusinessDevelopment();
  const sp = await searchParams;
  const business = BUSINESS_UNITS.some((b) => b.code === sp.business) ? sp.business! : "";
  const mine = sp.mine === "1";
  const people = await loadTeam(supabase);
  const [all, transitions] = await Promise.all([loadOpportunities(supabase, people), loadTransitions(supabase)]);
  const rows = all.filter((r) => (!business || r.business === business) && (!mine || r.owner_id === user.id || r.collaborator_ids.includes(user.id)));
  const open = rows.filter((r) => r.outcome === "open");
  const closed = { won: rows.filter((r) => r.outcome === "won").length, lost: rows.filter((r) => r.outcome === "lost").length, closed: rows.filter((r) => r.outcome === "closed").length };
  const today = todayInKampala();
  const focus = OPEN_STAGES.some((s) => s.value === sp.stage) ? sp.stage! : OPEN_STAGES[0].value;
  const qs = (change: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const merged = { business: business || null, mine: mine ? "1" : null, ...change };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    return p.toString() ? `?${p}` : "";
  };

  return (
    <div className="ux-page ux-page--wide ux-leads">
      <PageHeader
        eyebrow="Business development"
        title="Pipeline board"
        description="Open opportunities by stage. Use Move on a card to change its stage; the same rules apply as on the opportunity page."
        actions={<Link href={`/admin/pipeline${business ? `?business=${business}` : ""}`} className="ux-btn ux-btn--secondary">List</Link>}
      />

      <div className="ux-toolbar">
        <div className="ux-filters" role="group" aria-label="Board filters">
          <Link href={`/admin/pipeline/board${qs({ business: null })}`} className={`ux-chip ${!business ? "is-on" : ""}`}>All businesses</Link>
          {BUSINESS_UNITS.map((b) => (
            <Link key={b.code} href={`/admin/pipeline/board${qs({ business: b.code })}`} className={`ux-chip ${business === b.code ? "is-on" : ""}`}>{b.shortName}</Link>
          ))}
          <Link href={`/admin/pipeline/board${qs({ mine: mine ? null : "1" })}`} className={`ux-chip ${mine ? "is-on" : ""}`}>Involving me</Link>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {open.length} open · <Link href={`/admin/pipeline?outcome=won${business ? `&business=${business}` : ""}`}>{closed.won} won</Link>
          {" · "}<Link href={`/admin/pipeline?outcome=lost${business ? `&business=${business}` : ""}`}>{closed.lost} lost</Link>
          {" · "}<Link href={`/admin/pipeline?outcome=closed${business ? `&business=${business}` : ""}`}>{closed.closed} closed</Link>
        </span>
      </div>
      <p className="ux-muted" style={{ fontSize: 12, margin: "0 0 12px" }}>Column totals are estimates per currency, never converted or weighted.</p>

      {all.length === 0 ? (
        <EmptyState title="No opportunities yet.">Opportunities are created from qualified leads in Lead qualification.</EmptyState>
      ) : (
        <>
          <BoardStagePicker stages={OPEN_STAGES.map((s) => ({ value: s.value, label: s.label, count: open.filter((r) => r.stage === s.value).length }))}
            current={focus} hrefBase={`/admin/pipeline/board${qs({ stage: null })}`} />
          <div className="ux-board" data-focus={focus}>
            {OPEN_STAGES.map((s) => {
              const cards = open.filter((r) => r.stage === s.value)
                .sort((a, b) => String(a.next_action_on ?? "9").localeCompare(String(b.next_action_on ?? "9")));
              const totals = totalsByCurrency(cards);
              return (
                <section key={s.value} className="ux-board-col" data-stage={s.value} aria-label={s.label}>
                  <header>
                    <b>{s.label}</b><span className="ux-count">{cards.length}</span>
                    <small>{cards.length ? formatTotals(totals) : "Empty"}{totals.withoutValue ? ` · ${totals.withoutValue} no value` : ""}</small>
                  </header>
                  {cards.map((r) => {
                    const v = currentValue(r);
                    const late = r.next_action_on && r.next_action_on < today;
                    const moves = allowedMoves(r.stage, transitions);
                    return (
                      <article key={r.id} className="ux-board-card">
                        <Link href={`/admin/pipeline/${r.id}`} className="ux-cell-main">{r.title}</Link>
                        <span className="ux-cell-sub">{r.reference} · {r.organisation}</span>
                        <span className="ux-cell-sub">{businessLabel(r.business)} · {v ? `${formatMoney(v.amount, v.currency)}${v.agreed ? "" : " est."}` : "No value yet"}</span>
                        <div className="ux-board-card-foot">
                          <span title={r.owner ?? "Not assigned"} className={`ux-initials ${r.owner ? "" : "is-empty"}`}>{r.owner ? initials(r.owner) : "–"}</span>
                          <span className={late ? "ux-overdue" : "ux-muted"} style={{ fontSize: 12 }}>
                            {r.next_action_on ? `${late ? "Overdue " : ""}${formatDay(r.next_action_on)}` : "No next action"}
                          </span>
                          <MoveButton id={r.id} reference={r.reference} stage={r.stage}
                            moves={moves.map((m) => ({ to_stage: m.to_stage, kind: m.kind, note_required: m.note_required }))}
                            value={{ amount: v?.amount ?? null, currency: v?.currency ?? null }}
                            triggerClass="ux-btn ux-btn--secondary ux-btn--sm" />
                        </div>
                      </article>
                    );
                  })}
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
