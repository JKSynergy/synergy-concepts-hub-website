// Opportunities listed on a lead or organisation page (server component).
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState, Section, StatusMark } from "@/components/ux/primitives";
import { businessLabel } from "@/lib/business-units";
import { formatDay } from "@/lib/sales-leads/dates";
import { reasonLabel, stageLabel, stagePosition } from "@/lib/pipeline/stages";
import { formatValue } from "@/lib/pipeline/value";
import type { OpportunityRow } from "./data";

const OUTCOME_TONE: Record<string, "info" | "success" | "warning" | "neutral"> = {
  open: "info", won: "success", lost: "warning", closed: "neutral",
};

export default function OpportunitiesSection({
  rows, empty, aside, note,
}: {
  rows: OpportunityRow[];
  empty: ReactNode;
  aside?: ReactNode;
  note?: ReactNode;
}) {
  const sorted = rows.slice().sort((a, b) =>
    Number(b.outcome === "open") - Number(a.outcome === "open") || stagePosition(b.stage) - stagePosition(a.stage));
  const open = rows.filter((r) => r.outcome === "open").length;
  const won = rows.filter((r) => r.outcome === "won").length;
  const title = rows.length ? `Opportunities (${open} open${won ? `, ${won} won` : ""})` : "Opportunities";
  return (
    <Section title={title} aside={aside}>
      {rows.length === 0 ? <EmptyState title="No opportunities yet">{empty}</EmptyState> : (
        // ux-leads keeps stage labels in sentence case on pages outside the pipeline (organisations).
        <div className="ux-leads">
          {sorted.map((r) => (
            <div key={r.id} className="ux-row ux-row--plain">
              <span className="ux-row-main">
                <Link href={`/admin/pipeline/${r.id}`}>{r.title}</Link>
                <small>
                  {r.reference} · {businessLabel(r.business)} · {formatValue(r)} · {r.owner ?? "No owner"}
                  {r.outcome === "open" && r.next_action_on ? ` · next action ${formatDay(r.next_action_on)}` : ""}
                </small>
              </span>
              <span className="ux-row-end">
                <StatusMark tone={OUTCOME_TONE[r.outcome] ?? "neutral"}>{stageLabel(r.stage)}</StatusMark>
                {r.outcome !== "open" && r.outcome_reason ? <small className="ux-muted" style={{ display: "block" }}>{reasonLabel(r.outcome, r.outcome_reason)}</small> : null}
              </span>
            </div>
          ))}
        </div>
      )}
      {note && rows.length ? <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>{note}</p> : null}
    </Section>
  );
}
