import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { EmptyState, PageHeader, Section } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid } from "@/lib/organisations/validate";
import { businessLabel } from "@/lib/business-units";
import { formatDueMoment, formatMoment } from "@/lib/activities/dates";
import { loadActivities, loadPickers } from "@/lib/activities/load";
import { HISTORY_LABELS, KIND_LABELS, PRIORITY_LABELS, type ActivityKind, type Priority } from "@/lib/activities/vocab";
import { ActivityTimeline, DueText, StatusText, kindText } from "../timeline";
import {
  ArchiveButton, AssignButton, CancelButton, CompleteButton, EditDetailsButton, LinksButton, ReopenButton, RescheduleButton,
  type ActivityLite,
} from "../activity-forms";

const LINK_WORD: Record<string, string> = { contact: "contact", sales_lead: "lead", opportunity: "opportunity", tender: "tender" };
const FIELD_WORD: Record<string, string> = {
  subject: "subject", details: "details", direction: "direction", business: "business", priority: "priority",
  starts_at: "start", ends_at: "end", organization_id: "organisation", outcome: "outcome", occurred_at: "when it happened",
};

export default async function ActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const people = await loadTeam(supabase);
  const [a] = await loadActivities(supabase, people, { ids: [id], includeArchived: true });
  if (!a) notFound();

  const [{ data: history }, followUps, previous, pickers] = await Promise.all([
    supabase.from("activity_history").select("*").eq("activity_id", id).order("created_at", { ascending: false }).limit(200),
    supabase.from("activities").select("id").eq("follows_activity_id", id).then(({ data }) =>
      loadActivities(supabase, people, { ids: (data ?? []).map((x) => x.id as string), includeArchived: false })),
    a.follows_activity_id ? loadActivities(supabase, people, { ids: [a.follows_activity_id] }) : Promise.resolve([]),
    a.organization_id ? loadPickers(supabase, a.organization_id) : Promise.resolve(null),
  ]);

  const now = new Date();
  const who = (pid: string | null) => (pid ? people.find((p) => p.id === pid)?.name ?? "A former team member" : "System");
  const owner = a.owner_id === user.id;
  const creator = a.created_by === user.id;
  const live = !a.archived_at;
  const planned = a.status === "planned";
  const canEdit = live && (isAdmin || owner || creator);
  const canRun = live && (isAdmin || owner);
  const lite: ActivityLite = {
    id: a.id, reference: a.reference, kind: a.kind, status: a.status, subject: a.subject, details: a.details, priority: a.priority,
    direction: a.direction, business: a.business, outcome: a.outcome, occurred_at: a.occurred_at, due_on: a.due_on, due_time: a.due_time,
    owner_id: a.owner_id, links: a.links.map((l) => ({ kind: l.kind, id: l.id, label: l.label })),
  };
  const nextOptions = a.links.filter((l) => l.kind === "lead" || l.kind === "opportunity").map((l) => ({
    v: `${l.kind === "lead" ? "sales_lead" : "opportunity"}:${l.id}`, l: `${l.kind === "lead" ? "Lead" : "Opportunity"} ${l.label}`,
  }));
  const linkName = (kind: string | null, lid: string | null) => {
    const hit = a.links.find((l) => l.id === lid);
    return hit ? hit.label : `a ${LINK_WORD[kind ?? ""] ?? "record"}`;
  };

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/activities" className="ux-back">← Follow-ups</Link>
      <PageHeader
        eyebrow={`${KIND_LABELS[a.kind as ActivityKind] ?? a.kind} ${a.reference}`}
        title={a.subject}
        description={
          <span className="ux-marks">
            <StatusText status={a.status} />
            {planned ? <DueText a={a} now={now} /> : null}
            <span>{planned ? "Owner" : "By"}: {a.owner}</span>
          </span>
        }
        actions={live ? (
          <>
            {planned && canRun ? <CompleteButton a={lite} nextOptions={nextOptions} /> : null}
            {planned && canRun ? <RescheduleButton a={lite} /> : null}
            {planned ? <AssignButton a={lite} people={people} isAdmin={isAdmin} currentUserId={user.id} /> : null}
            {!planned && canRun && a.kind !== "note" ? <ReopenButton a={lite} /> : null}
          </>
        ) : undefined}
      />

      {a.archived_at ? (
        <div className="ux-notice">
          Archived {formatMoment(a.archived_at)}{a.archive_reason ? `: ${a.archive_reason}` : ""}. It is kept on record, hidden from timelines and lists, and cannot be changed.
        </div>
      ) : null}
      {planned && live && !canRun ? (
        <div className="ux-notice">
          {creator ? "You created this follow-up for someone else: you can edit or cancel it, but only its owner or an administrator can complete or reschedule it."
            : "Only the owner or an administrator can complete, reschedule or hand over this follow-up."}
        </div>
      ) : null}

      <Section title="Details" aside={canEdit ? <EditDetailsButton a={lite} /> : undefined}>
        <dl className="ux-dl">
          <Row label="Kind" value={kindText(a)} />
          <Row label="Organisation" value={a.organization_id && a.organisation ? <Link href={`/admin/organisations/${a.organization_id}`}>{a.organisation}</Link>
            : <span className="ux-muted">None yet (about a lead without an organisation)</span>} />
          {a.business ? <Row label="Business" value={businessLabel(a.business)} /> : null}
          <Row label="Priority" value={PRIORITY_LABELS[a.priority as Priority] ?? a.priority} />
          {a.due_on ? <Row label={planned ? "Due" : "Was due"} value={<><DueText a={{ ...a, status: "planned" }} now={planned ? now : new Date(0)} />
            {a.reschedule_count ? <span className="ux-muted"> · rescheduled {a.reschedule_count} time{a.reschedule_count === 1 ? "" : "s"}</span> : null}</>} /> : null}
          {a.occurred_at ? <Row label="Happened" value={formatMoment(a.occurred_at)} /> : null}
          {a.starts_at ? <Row label="Meeting" value={`${formatMoment(a.starts_at)}${a.ends_at ? ` to ${formatMoment(a.ends_at)}` : ""}`} /> : null}
          {a.status === "completed" ? <Row label="Outcome" value={a.outcome ? <span style={{ whiteSpace: "pre-line" }}>{a.outcome}</span> : null} /> : null}
          {a.status === "cancelled" ? <Row label="Cancelled" value={`${formatMoment(a.cancelled_at)}${a.cancel_reason ? `: ${a.cancel_reason}` : ""}`} /> : null}
          <Row label="Owner" value={a.owner} />
          <Row label="Created" value={`${formatMoment(a.created_at)} by ${a.creator}`} />
          {a.details ? <Row label="Details" value={<span style={{ whiteSpace: "pre-line" }}>{a.details}</span>} /> : null}
        </dl>
        {live && (planned && (isAdmin || owner || creator) || isAdmin) ? (
          <div style={{ marginTop: 10, display: "flex", gap: 16 }}>
            {planned && (isAdmin || owner || creator) ? <CancelButton a={lite} /> : null}
            {isAdmin ? <ArchiveButton a={lite} /> : null}
          </div>
        ) : null}
      </Section>

      <Section title="Linked records" aside={canEdit && pickers ? <LinksButton a={lite} pickers={pickers} /> : undefined}>
        {a.links.length === 0 ? <p className="ux-muted" style={{ margin: 0 }}>Linked to the organisation only.</p> : (
          <ul className="ux-plainlist">
            {a.links.map((l) => (
              <li key={l.id}><span className="ux-muted">{l.kind === "lead" ? "Lead" : l.kind === "opportunity" ? "Opportunity" : "Contact"}:</span>{" "}
                <Link href={l.href}>{l.label}</Link></li>
            ))}
          </ul>
        )}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>
          It appears once on each linked record's timeline and on the organisation's. Completing it never changes an opportunity's stage, value or outcome.
        </p>
      </Section>

      {previous.length || followUps.length ? (
        <Section title="Follow-up chain">
          {previous.length ? <><p className="ux-muted" style={{ margin: "0 0 4px", fontSize: 13 }}>Follows</p><ActivityTimeline rows={previous} now={now} hideLinks={a.links.map((l) => l.id)} /></> : null}
          {followUps.length ? <><p className="ux-muted" style={{ margin: "12px 0 4px", fontSize: 13 }}>Followed by</p><ActivityTimeline rows={followUps} now={now} hideLinks={a.links.map((l) => l.id)} /></> : null}
        </Section>
      ) : null}

      <Section title="History">
        {(history ?? []).length === 0 ? <EmptyState title="No history yet" /> : (
          <div>
            {(history ?? []).map((h) => (
              <div key={h.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  {historyText(h, who, linkName)}
                  <small>{who(h.actor_id)}{h.reason ? ` · ${h.reason}` : ""}</small>
                </span>
                <span className="ux-row-end ux-muted">{formatMoment(h.created_at)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>History cannot be edited or deleted. Activities are never deleted; mistaken ones are archived by an administrator.</p>
      </Section>
    </div>
  );
}

type H = {
  event: string; from_status: string | null; to_status: string | null; from_owner: string | null; to_owner: string | null;
  from_due_at: string | null; to_due_at: string | null; link_kind: string | null; link_id: string | null;
  changes: Record<string, unknown> | null;
};

function historyText(h: H, who: (id: string | null) => string, linkName: (k: string | null, id: string | null) => string): string {
  const base = HISTORY_LABELS[h.event] ?? h.event;
  switch (h.event) {
    case "assigned": return h.from_owner ? `Owner: ${who(h.from_owner)} → ${who(h.to_owner)}` : `Owner: ${who(h.to_owner)}`;
    case "rescheduled": return `Rescheduled: ${h.from_due_at ? formatDueMoment(h.from_due_at) : "no date"} → ${h.to_due_at ? formatDueMoment(h.to_due_at) : "no date"}`;
    case "reopened": return `Reopened (was ${h.from_status === "cancelled" ? "cancelled" : "done"})${h.to_due_at ? `, due ${formatDueMoment(h.to_due_at)}` : ""}`;
    case "link_added": return `Linked to ${linkName(h.link_kind, h.link_id)}`;
    case "link_removed": return `Link removed: ${linkName(h.link_kind, h.link_id)}`;
    case "updated": {
      const keys = Object.keys(h.changes ?? {}).map((k) => FIELD_WORD[k] ?? k);
      return keys.length ? `Edited ${keys.join(", ")}` : base;
    }
    default: return base;
  }
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value || <span className="ux-muted">Not recorded</span>}</dd>
    </div>
  );
}
