import Link from "next/link";
import { EmptyState, StatusMark } from "@/components/ux/primitives";
import { businessLabel } from "@/lib/business-units";
import { formatDay, isOverdue } from "@/lib/sales-leads/dates";
import { LEAD_STATUSES, STATUS_TONE, labelOf, reasonLabel } from "@/lib/sales-leads/vocab";

export type OrgLeadRow = {
  id: string;
  reference: string;
  title: string;
  status: string;
  status_reason: string | null;
  next_action: string | null;
  next_action_on: string | null;
  owner: string | null;
  businesses: string[];
};

/** The organisation's sales leads (Client Acquisition, Phase 2), newest first. */
export default function LeadsSection({ rows, today }: { rows: OrgLeadRow[]; today: string }) {
  if (rows.length === 0) {
    return <EmptyState title="No leads yet">Record a lead when this organisation may need Synergy&apos;s services.</EmptyState>;
  }
  return (
    <div className="ux-leads">
      {rows.map((r) => {
        const late = isOverdue(r.status, r.next_action_on, today);
        return (
          <Link key={r.id} href={`/admin/qualification/${r.id}`} className="ux-row ux-row--plain">
            <span className="ux-row-main">
              {r.title}
              <small>
                {[r.reference, r.businesses.map(businessLabel).join(", ") || null, r.owner ? `Owner: ${r.owner}` : null].filter(Boolean).join(" · ")}
              </small>
              <small className={late ? "ux-overdue" : undefined}>
                {r.next_action || r.next_action_on
                  ? `Next: ${r.next_action ?? "no action written"}${r.next_action_on ? ` · ${late ? "overdue since " : ""}${formatDay(r.next_action_on)}` : ""}`
                  : "No next action"}
              </small>
            </span>
            <span className="ux-row-end">
              <StatusMark tone={STATUS_TONE[r.status] ?? "neutral"}>{labelOf(LEAD_STATUSES, r.status)}</StatusMark>
              {r.status_reason ? <small className="ux-muted" style={{ display: "block" }}>{reasonLabel(r.status_reason)}</small> : null}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
