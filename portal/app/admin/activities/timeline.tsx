// Read-only rendering of activities: the timeline on organisation, contact, lead and
// opportunity pages, and the rows in the Follow-ups workspace. Due-today and overdue
// are computed here, on page load, in Kampala time.
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusMark } from "@/components/ux/primitives";
import { businessLabel } from "@/lib/business-units";
import { dueState, formatDue, formatMoment } from "@/lib/activities/dates";
import { DIRECTION_LABELS, KIND_LABELS, PRIORITY_LABELS, STATUS_LABELS, type ActivityKind, type Direction, type Priority } from "@/lib/activities/vocab";
import type { ActivityRow } from "@/lib/activities/load";

export function DueText({ a, now }: { a: Pick<ActivityRow, "status" | "due_on" | "due_time">; now: Date }) {
  const s = dueState(a.status, a.due_on, a.due_time, now);
  if (!s) return null;
  const label = s === "overdue" ? `Overdue · due ${formatDue(a.due_on, a.due_time)}` : s === "today" ? `Due today${a.due_time ? `, ${a.due_time.slice(0, 5)}` : ""}` : `Due ${formatDue(a.due_on, a.due_time)}`;
  return <span className={`ux-due${s === "upcoming" ? "" : ` ux-due--${s}`}`}>{label}</span>;
}

const STATUS_TONE: Record<string, "info" | "success" | "neutral"> = { planned: "info", completed: "success", cancelled: "neutral" };

export function StatusText({ status }: { status: string }) {
  return <StatusMark tone={STATUS_TONE[status] ?? "neutral"}>{STATUS_LABELS[status as keyof typeof STATUS_LABELS] ?? status}</StatusMark>;
}

export function kindText(a: Pick<ActivityRow, "kind" | "direction">): string {
  const k = KIND_LABELS[a.kind as ActivityKind] ?? a.kind;
  return a.direction ? `${k} · ${DIRECTION_LABELS[a.direction as Direction].toLowerCase()}` : k;
}

/** One activity per row, however many records it is linked to. */
export function ActivityTimeline({
  rows, now, showOrganisation = false, hideLinks = [], empty,
}: {
  rows: ActivityRow[];
  now: Date;
  showOrganisation?: boolean;
  /** Link targets not worth repeating on this page (the record being viewed). */
  hideLinks?: string[];
  empty?: ReactNode;
}) {
  if (rows.length === 0) return <>{empty ?? <p className="ux-muted" style={{ margin: 0 }}>No activities yet.</p>}</>;
  return (
    <div className="ux-timeline">
      {rows.map((a) => {
        const links = a.links.filter((l) => !hideLinks.includes(l.id));
        const when = a.status === "planned" ? null : a.status === "cancelled" ? a.cancelled_at : a.occurred_at;
        return (
          <div key={a.id} className={`ux-timeline-item${a.status === "cancelled" ? " is-cancelled" : ""}`}>
            <span className="ux-timeline-kind">{kindText(a)}</span>
            <div className="ux-timeline-main">
              <Link href={`/admin/activities/${a.id}`}>{a.subject}</Link>
              <small>
                <span className="ux-marks" style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                  <StatusText status={a.status} />
                  {a.status === "planned" ? <DueText a={a} now={now} /> : null}
                  {a.status === "planned" ? <span>Owner: {a.owner}</span> : <span>By {a.owner}</span>}
                  {a.priority !== "normal" ? <span>{PRIORITY_LABELS[a.priority as Priority]} priority</span> : null}
                  {a.business ? <span>{businessLabel(a.business)}</span> : null}
                  {showOrganisation && a.organisation && a.organization_id ? <Link href={`/admin/organisations/${a.organization_id}`}>{a.organisation}</Link> : null}
                  {links.map((l) => <Link key={l.id} href={l.href}>{l.label}</Link>)}
                </span>
              </small>
              {a.status === "completed" && a.outcome ? <p>{a.outcome}</p> : null}
              {a.status === "cancelled" && a.cancel_reason ? <p className="ux-muted">Cancelled: {a.cancel_reason}</p> : null}
            </div>
            <span className="ux-timeline-end">
              {when ? formatMoment(when) : a.reference}
              {when ? <><br />{a.reference}</> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** "Next follow-up" for a lead or opportunity (A8: shown beside, never replacing, the next action). */
export function NextFollowUpLine({ s, now }: {
  s: { next_activity_id: string | null; next_subject: string | null; next_due_on: string | null; next_due_time: string | null; open_count: number } | undefined;
  now: Date;
}) {
  if (!s?.next_activity_id) return <span className="ux-muted" style={{ fontSize: 13 }}>No follow-up planned</span>;
  return (
    <span style={{ fontSize: 13 }}>
      <Link href={`/admin/activities/${s.next_activity_id}`}>{s.next_subject}</Link>{" · "}
      <DueText a={{ status: "planned", due_on: s.next_due_on, due_time: s.next_due_time }} now={now} />
      {s.open_count > 1 ? <span className="ux-muted"> · {s.open_count} planned</span> : null}
    </span>
  );
}
