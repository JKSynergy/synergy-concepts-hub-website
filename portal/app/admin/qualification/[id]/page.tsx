import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { EmptyState, PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid } from "@/lib/organisations/validate";
import { DUPLICATE_REASONS } from "@/lib/organisations/vocab";
import { businessLabel } from "@/lib/business-units";
import { serviceInterestLabel } from "@/lib/bookings/requester";
import { FIT_BAND_LABELS, FIT_CRITERIA, FIT_RATING_LABELS, explainFit, type FitBand, type FitRating } from "@/lib/sales-leads/fit";
import { formatDay, isOverdue, todayInKampala } from "@/lib/sales-leads/dates";
import {
  BUDGET_STATUSES, DECISION_STATUSES, FIT_TONE, INFO_ORIGINS, LEAD_SOURCES, LEAD_STATUSES, QUALIFICATION_GAPS, STATUS_TONE,
  PRIORITY_LABELS, TIMELINES, UNVERIFIED_ORIGINS, labelOf, reasonLabel,
} from "@/lib/sales-leads/vocab";
import {
  ArchiveButton, BusinessesEditor, FitEditor, OrganisationLinker, PrioritySelect, SectionEditor, StatusChanger, VerifyButton, type LeadValues,
} from "./lead-editors";
import ConvertDialog from "./convert-dialog";
import OpportunitiesSection from "../../pipeline/opportunities-section";
import { loadOpportunities } from "../../pipeline/data";
import ActivitySection from "../../activities/activity-section";
import RelatedTenders from "../../tenders/related-tenders";
import { NextFollowUpLine } from "../../activities/timeline";
import { loadSummaries } from "@/lib/activities/load";

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Kampala" });

const money = (n: string | number | null, currency: string | null) =>
  n == null ? null : `${currency ?? ""} ${Number(n).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`.trim();

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, isAdmin, user } = await requireBusinessDevelopment();

  const { data: lead } = await supabase.from("sales_leads").select("*").eq("id", id).single();
  if (!lead) notFound();
  const archived = Boolean(lead.archived_at);

  const [{ data: businesses }, people, { data: organisations }, { data: history }, gaps, { data: enquiry }, { data: org }, { data: contacts }] =
    await Promise.all([
      supabase.from("sales_lead_businesses").select("business, services, is_primary").eq("sales_lead_id", id),
      loadTeam(supabase),
      supabase.from("organizations").select("id, name").is("archived_at", null).order("name").limit(2000),
      supabase.from("sales_lead_history").select("*").eq("sales_lead_id", id).order("created_at", { ascending: false }).limit(50),
      supabase.rpc("sales_lead_qualification_gaps", { p_id: id }).then((r) => (r.data ?? []) as string[]),
      lead.enquiry_id
        ? supabase.from("leads").select("id, name, email, phone, service_interest, message, status, created_at").eq("id", lead.enquiry_id).single()
        : Promise.resolve({ data: null }),
      lead.organization_id
        ? supabase.from("organizations").select("id, name, kind, district, archived_at").eq("id", lead.organization_id).single()
        : Promise.resolve({ data: null }),
      lead.organization_id
        ? supabase.from("organization_contacts").select("id, full_name, job_title, email, phone, archived_at").eq("organization_id", lead.organization_id).order("full_name")
        : Promise.resolve({ data: [] as { id: string; full_name: string; job_title: string | null; email: string | null; phone: string | null; archived_at: string | null }[] }),
    ]);

  // Suggestions are matches for a person to check; nothing is linked automatically.
  const suggestions =
    !archived && enquiry && !lead.organization_id
      ? ((await supabase.rpc("find_organization_duplicates", {
          p_name: enquiry.name, p_website: null, p_phone: enquiry.phone, p_email: enquiry.email, p_exclude: null,
        })).data ?? []).map((s: { id: string; name: string; reasons: string[] }) => ({
          id: s.id, name: s.name, reasons: s.reasons.map((r) => DUPLICATE_REASONS[r] ?? r).join(", "),
        }))
      : [];

  const opportunities = await loadOpportunities(supabase, people, { lead: id });
  const followUp = await loadSummaries(supabase, "sales_lead", [id]);
  const canConvert = !archived && lead.status === "qualified" && opportunities.length < bizRowsCount(businesses);
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const who = (pid: string | null) => (pid ? personName.get(pid) ?? "A former team member" : "System");
  const allContacts = contacts ?? [];
  const activeContacts = allContacts.filter((c) => !c.archived_at);
  const contact = allContacts.find((c) => c.id === lead.contact_id) ?? null;
  const decisionMaker = allContacts.find((c) => c.id === lead.decision_maker_contact_id) ?? null;
  const bizRows = (businesses ?? []).sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
  const ratings = Object.fromEntries(FIT_CRITERIA.map((c) => [c.key, lead[c.key] as string]));
  const fit = explainFit(ratings);
  const band = lead.fit_band_effective as FitBand;
  const today = todayInKampala();
  const overdue = isOverdue(lead.status, lead.next_action_on, today);
  const unverified = (UNVERIFIED_ORIGINS as readonly string[]).includes(lead.info_origin) && !lead.verified_at;
  const canEdit = !archived;
  const working = ["new", "assessing", "awaiting_info", "on_hold"].includes(lead.status);

  const values: LeadValues = {
    id: lead.id, title: lead.title, source: lead.source, source_detail: lead.source_detail, enquiry: Boolean(lead.enquiry_id),
    status: lead.status, organization_id: lead.organization_id, contact_id: lead.contact_id,
    decision_maker_contact_id: lead.decision_maker_contact_id, owner_id: lead.owner_id, needs: lead.needs,
    budget_status: lead.budget_status, budget_min: lead.budget_min, budget_max: lead.budget_max, currency: lead.currency,
    timeline: lead.timeline, decision_date: lead.decision_date, decision_status: lead.decision_status,
    next_action: lead.next_action, next_action_on: lead.next_action_on, notes: lead.notes, info_origin: lead.info_origin,
  };
  const pickerContacts = activeContacts.map((c) => ({ id: c.id, full_name: c.full_name, job_title: c.job_title }));
  const edit = (section: Parameters<typeof SectionEditor>[0]["section"]) =>
    canEdit ? <SectionEditor section={section} lead={values} contacts={pickerContacts} people={people} /> : undefined;

  const budget =
    lead.budget_min != null || lead.budget_max != null
      ? [money(lead.budget_min, lead.currency), money(lead.budget_max, lead.currency)].filter(Boolean).join(" to ")
      : null;

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/qualification" className="ux-back">← Lead qualification</Link>
      <PageHeader
        eyebrow={`Lead ${lead.reference}`}
        title={lead.title}
        description={
          <span className="ux-marks">
            <StatusMark tone={STATUS_TONE[lead.status] ?? "neutral"}>{labelOf(LEAD_STATUSES, lead.status)}</StatusMark>
            <StatusMark tone={FIT_TONE[band] ?? "neutral"}>{FIT_BAND_LABELS[band] ?? band}</StatusMark>
            {archived ? <StatusMark tone="warning">Archived</StatusMark> : null}
            {lead.status_reason ? <span>{reasonLabel(lead.status_reason)}</span> : null}
          </span>
        }
        actions={
          <>
            <ConvertDialog leadId={id} people={people} showTrigger={canConvert} />
            {canEdit ? <StatusChanger leadId={id} status={lead.status} gaps={gaps} /> : null}
            {isAdmin ? <ArchiveButton leadId={id} archived={archived} /> : null}
          </>
        }
      />

      {archived ? (
        <div className="ux-notice">This lead is archived. It cannot be changed until an administrator restores it. Nothing was deleted.</div>
      ) : null}

      <div className="ux-notice ux-nextaction">
        <div>
          <span className="ux-muted" style={{ fontSize: 12 }}>Next action · {lead.owner_id ? who(lead.owner_id) : "No owner yet"}</span>
          <b>{lead.next_action ?? "No next action recorded"}</b>
          {lead.next_action_on ? (
            <span className={overdue ? "ux-overdue" : "ux-muted"} style={{ fontSize: 13 }}>
              {overdue ? "Overdue since " : "Due "}{formatDay(lead.next_action_on)}
            </span>
          ) : <span className="ux-muted" style={{ fontSize: 13 }}>No date set</span>}
        </div>
        {canEdit ? <SectionEditor section="next" lead={values} people={people} trigger="Update" triggerClass="ux-btn ux-btn--secondary ux-btn--sm" /> : null}
      </div>
      <div className="ux-notice ux-nextaction">
        <div>
          <span className="ux-muted" style={{ fontSize: 12 }}>Next follow-up</span>
          <NextFollowUpLine s={followUp.get(id)} now={new Date()} />
        </div>
      </div>

      {canEdit && working ? (
        gaps.length === 0 ? (
          <div className="ux-notice ux-notice--ok">Everything needed to qualify this lead is recorded.</div>
        ) : (
          <div className="ux-notice">
            <b>To qualify, still needed:</b> {gaps.map((g) => QUALIFICATION_GAPS[g] ?? g).join("; ")}. Budget, timing and the
            decision maker may stay unknown.
          </div>
        )
      ) : null}

      {unverified ? (
        <div className="ux-notice" role="status" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span><b>Unverified information.</b> Some details came from {lead.info_origin === "ai_suggested" ? "an AI suggestion" : "an external source"}. Check them before qualifying.</span>
          {canEdit ? <VerifyButton leadId={id} /> : null}
        </div>
      ) : null}

      <Section
        title="Organisation and contact"
        aside={canEdit ? (
          <OrganisationLinker
            leadId={id} currentOrgId={lead.organization_id} organisations={organisations ?? []} suggestions={suggestions}
            hasEnquiry={Boolean(enquiry)} enquirer={enquiry ? { name: enquiry.name, email: enquiry.email, phone: enquiry.phone } : null}
            people={people} qualified={lead.status === "qualified"}
          />
        ) : undefined}
      >
        <dl className="ux-dl">
          <Row label="Organisation" value={org ? (
            <><Link href={`/admin/organisations/${org.id}`}>{org.name}</Link>{org.kind === "individual" ? " (individual)" : ""}{org.district ? ` · ${org.district}` : ""}</>
          ) : <span className="ux-muted">Not linked yet{suggestions.length ? `: ${suggestions.length} possible match${suggestions.length === 1 ? "" : "es"} to check` : ""}</span>} />
          <Row
            label="Contact"
            value={contact ? (
              <>{contact.full_name}{contact.job_title ? `, ${contact.job_title}` : ""}
                <span className="ux-cell-sub">{[contact.email, contact.phone].filter(Boolean).join(" · ")}</span></>
            ) : null}
            action={org && canEdit ? <SectionEditor section="contact" lead={values} contacts={pickerContacts} /> : undefined}
          />
        </dl>
      </Section>

      {enquiry ? (
        <Section title="Original website enquiry">
          <dl className="ux-dl">
            <Row label="From" value={<>{enquiry.name}<span className="ux-cell-sub">{[enquiry.email, enquiry.phone].filter(Boolean).join(" · ")}</span></>} />
            <Row label="Interested in" value={serviceInterestLabel(enquiry.service_interest)} />
            <Row label="Message" value={enquiry.message ? <span style={{ whiteSpace: "pre-line" }}>{enquiry.message}</span> : null} />
            <Row label="Received" value={<>{fmtTime(enquiry.created_at)} · <Link href="/admin/leads">Website enquiries</Link></>} />
          </dl>
          <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>Kept exactly as received. Qualification never changes or deletes it.</p>
        </Section>
      ) : null}

      <Section title="Synergy businesses" aside={canEdit ? (
        <BusinessesEditor leadId={id} value={bizRows.map((b) => ({ business: b.business, services: b.services, is_primary: b.is_primary }))} />
      ) : undefined}>
        {bizRows.length === 0 ? (
          <EmptyState title="No business chosen yet">Choose which of the four Synergy businesses could serve this prospect.</EmptyState>
        ) : (
          <div>
            {bizRows.map((b) => (
              <div key={b.business} className="ux-row ux-row--plain">
                <span className="ux-row-main">{businessLabel(b.business)}<small>{b.services || "Services not recorded yet"}</small></span>
                <span className="ux-row-end ux-muted">{b.is_primary ? "Primary" : ""}</span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <OpportunitiesSection
        rows={opportunities}
        empty={lead.status === "qualified"
          ? "Press Create opportunities to open one opportunity for each Synergy business pursuing this lead."
          : "Opportunities are created once the lead is qualified."}
        note="While this lead has opportunities it stays qualified, keeps its organisation, and keeps the businesses that have opportunities."
      />

      <RelatedTenders supabase={supabase} column="origin_lead_id" ids={[id]} title="Related tenders" />

      <ActivitySection
        supabase={supabase} people={people} userId={user.id} kind="sales_lead" id={id} organisationId={lead.organization_id}
        preset={{ organization_id: lead.organization_id, leads: [id], contacts: lead.contact_id ? [lead.contact_id] : [] }}
        canAdd={!archived && !(org?.archived_at)}
        note="Includes the activities of this lead's opportunities. Completing an activity never changes the lead's status or next action."
      />

      <Section title="Needs" aside={edit("needs")}>
        {lead.needs ? <p style={{ whiteSpace: "pre-line", margin: 0 }}>{lead.needs}</p> : <p className="ux-muted" style={{ margin: 0 }}>Not described yet.</p>}
      </Section>

      <Section title="Budget and timing" aside={edit("budget")}>
        <dl className="ux-dl">
          <Row label="Budget" value={<>{labelOf(BUDGET_STATUSES, lead.budget_status)}{budget ? ` · ${budget}` : ""}</>} />
          <Row label="Buying timeline" value={labelOf(TIMELINES, lead.timeline)} />
        </dl>
      </Section>

      <Section title="Decision" aside={edit("decision")}>
        <dl className="ux-dl">
          <Row label="Decision making" value={labelOf(DECISION_STATUSES, lead.decision_status)} />
          <Row label="Decision maker" value={decisionMaker ? `${decisionMaker.full_name}${decisionMaker.job_title ? `, ${decisionMaker.job_title}` : ""}` : "Not yet known"} />
          <Row label="Expected decision" value={lead.decision_date ? formatDay(lead.decision_date) : "Not yet known"} />
        </dl>
      </Section>

      <Section title="Fit assessment" aside={canEdit ? (
        <FitEditor leadId={id} ratings={ratings} notes={lead.fit_notes} override={lead.fit_override} overrideReason={lead.fit_override_reason} />
      ) : undefined}>
        <p style={{ margin: "0 0 12px" }}>
          <StatusMark tone={FIT_TONE[band] ?? "neutral"}>{FIT_BAND_LABELS[band] ?? band}</StatusMark>{" "}
          {lead.fit_override ? (
            <>Set by a person: {lead.fit_override_reason}. <span className="ux-muted">The rules give {FIT_BAND_LABELS[lead.fit_band as FitBand]}: {fit.reason}</span></>
          ) : <>{fit.reason}</>}
        </p>
        <table className="ux-fit">
          <tbody>
            {FIT_CRITERIA.map((c) => (
              <tr key={c.key}>
                <th scope="row">{c.label}</th>
                <td>
                  <span className={lead[c.key] === "unknown" ? "ux-muted" : undefined}>{FIT_RATING_LABELS[lead[c.key] as FitRating]}</span>
                  <small>{c.question}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {lead.fit_notes ? <p style={{ whiteSpace: "pre-line", marginTop: 12 }}><span className="ux-muted">Evidence: </span>{lead.fit_notes}</p> : null}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 10 }}>
          No score and no weights: the band follows four written rules, and unknown never counts against the prospect.
        </p>
      </Section>

      <Section title="Lead and source" aside={edit("basics")}>
        <dl className="ux-dl">
          <Row label="Priority" value={canEdit ? <PrioritySelect leadId={id} value={lead.priority ?? null} />
            : lead.priority ? PRIORITY_LABELS[lead.priority] : "Not set"} />
          <Row label="Source" value={<>{labelOf(LEAD_SOURCES, lead.source)}{lead.source_detail ? ` · ${lead.source_detail}` : ""}</>} />
          <Row label="Information from" value={<>{labelOf(INFO_ORIGINS, lead.info_origin)}{lead.verified_at ? ` · checked by ${who(lead.verified_by)} on ${formatDay(lead.verified_at)}` : ""}</>} />
          <Row label="Recorded" value={`${fmtTime(lead.created_at)} by ${who(lead.created_by)}`} />
          {lead.external_ref ? <Row label="Imported from" value={<code>{lead.external_ref}</code>} /> : null}
          {lead.qualified_at ? <Row label="Qualified" value={`${fmtTime(lead.qualified_at)} by ${who(lead.qualified_by)}`} /> : null}
        </dl>
      </Section>

      <Section title="Notes" aside={edit("notes")}>
        {lead.notes ? <p style={{ whiteSpace: "pre-line", margin: 0 }}>{lead.notes}</p> : <p className="ux-muted" style={{ margin: 0 }}>No notes yet.</p>}
      </Section>

      <Section title="History">
        {(history ?? []).length === 0 ? <EmptyState title="No history yet" /> : (
          <div>
            {(history ?? []).map((h) => (
              <div key={h.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  {historyLabel(h)}
                  <small>{who(h.actor_id)}{h.note ? ` · ${h.note}` : ""}</small>
                </span>
                <span className="ux-row-end ux-muted">{fmtTime(h.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

function historyLabel(h: { event: string; from_status: string | null; to_status: string | null; reason: string | null; fit_band: string | null; fit_override: string | null }): string {
  const st = (s: string | null) => labelOf(LEAD_STATUSES, s);
  switch (h.event) {
    case "created": return "Lead recorded";
    case "status_changed": return `${st(h.from_status)} → ${st(h.to_status)}${h.reason ? ` (${reasonLabel(h.reason)})` : ""}`;
    case "fit_overridden": return `Fit set to ${FIT_BAND_LABELS[h.fit_override as FitBand] ?? h.fit_override} by a person (rules gave ${FIT_BAND_LABELS[h.fit_band as FitBand] ?? h.fit_band})`;
    case "fit_override_removed": return `Fit override removed; rules give ${FIT_BAND_LABELS[h.fit_band as FitBand] ?? h.fit_band}`;
    case "verified": return "Externally sourced information checked";
    case "archived": return "Archived";
    case "restored": return "Restored";
    default: return h.event;
  }
}

const bizRowsCount = (b: unknown[] | null) => (b ?? []).length;

function Row({ label, value, action }: { label: string; value: ReactNode; action?: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {value || <span className="ux-muted">Not recorded</span>}
        {action ? <> {action}</> : null}
      </dd>
    </div>
  );
}
