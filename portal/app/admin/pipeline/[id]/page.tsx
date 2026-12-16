import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { EmptyState, PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid } from "@/lib/organisations/validate";
import { businessLabel } from "@/lib/business-units";
import { FIT_BAND_LABELS, type FitBand } from "@/lib/sales-leads/fit";
import { formatDay, todayInKampala } from "@/lib/sales-leads/dates";
import { FIT_TONE, LEAD_STATUSES, labelOf } from "@/lib/sales-leads/vocab";
import { STAGE_GAPS, VALUE_STATUSES, allowedMoves, reasonLabel, stageLabel, stagePosition, stageRequirements } from "@/lib/pipeline/stages";
import { formatMoney } from "@/lib/pipeline/value";
import { loadTransitions } from "../data";
import ActivitySection from "../../activities/activity-section";
import RelatedTenders from "../../tenders/related-tenders";
import RelatedProposals from "../../proposals/related-proposals";
import { BookingLinker, OpportunityOffer } from "../../proposals/opportunity-offers";
import { NextFollowUpLine } from "../../activities/timeline";
import { loadSummaries } from "@/lib/activities/load";
import {
  CollaboratorsEditor, MoveButton, OwnerEditor, RelationshipPrompt, ReopenButton, SectionEditor, ValueEditor, type OppValues,
} from "../opportunity-editors";

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Kampala" });

const OUTCOME_TONE: Record<string, "info" | "success" | "warning" | "neutral"> = {
  open: "info", won: "success", lost: "warning", closed: "neutral",
};

export default async function OpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();

  const { data: o } = await supabase.from("opportunities").select("*").eq("id", id).single();
  if (!o) notFound();

  const [people, transitions, { data: lead }, { data: org }, { data: contacts }, { data: history }, { data: collabs }, { data: rel }] =
    await Promise.all([
      loadTeam(supabase),
      loadTransitions(supabase),
      supabase.from("sales_leads").select("id, reference, title, status, fit_band_effective, enquiry_id, source, archived_at").eq("id", o.sales_lead_id).single(),
      supabase.from("organizations").select("id, name, district, archived_at").eq("id", o.organization_id).single(),
      supabase.from("organization_contacts").select("id, full_name, job_title, email, phone, archived_at").eq("organization_id", o.organization_id).order("full_name"),
      supabase.from("opportunity_history").select("*").eq("opportunity_id", id).order("created_at", { ascending: false }).limit(100),
      supabase.from("opportunity_collaborators").select("profile_id").eq("opportunity_id", id),
      supabase.from("organization_businesses").select("relationship_status, account_owner_id, notes").eq("organization_id", o.organization_id).eq("business_code", o.business).maybeSingle(),
    ]);

  const personName = new Map(people.map((p) => [p.id, p.name]));
  const who = (pid: string | null) => (pid ? personName.get(pid) ?? "A former team member" : "System");
  const allContacts = contacts ?? [];
  const contact = allContacts.find((c) => c.id === o.contact_id) ?? null;
  const pickerContacts = allContacts.filter((c) => !c.archived_at).map((c) => ({ id: c.id, full_name: c.full_name, job_title: c.job_title }));
  const collaboratorIds = (collabs ?? []).map((c) => c.profile_id as string);
  const today = todayInKampala();
  const isOpen = o.outcome === "open";
  const actionOverdue = isOpen && o.next_action_on && String(o.next_action_on) < today;
  const closeLate = isOpen && o.expected_close_on && String(o.expected_close_on) < today;
  const moves = isOpen ? allowedMoves(o.stage, transitions) : [];
  const next = isOpen && stagePosition(o.stage) < 9 ? moves.find((m) => stagePosition(m.to_stage) === stagePosition(o.stage) + 1) : undefined;
  const nextGaps = next ? (((await supabase.rpc("opportunity_stage_gaps", { p_id: id, p_stage: next.to_stage })).data ?? []) as string[]) : [];
  const lastClose = (history ?? []).find((h) => h.event === "stage_changed" && h.to_stage === o.stage);
  const followUp = (await loadSummaries(supabase, "opportunity", [id])).get(id);

  const values: OppValues = {
    id: o.id, title: o.title, description: o.description, contact_id: o.contact_id, expected_close_on: o.expected_close_on,
    next_action: o.next_action, next_action_on: o.next_action_on, notes: o.notes,
  };
  const edit = (section: Parameters<typeof SectionEditor>[0]["section"]) =>
    <SectionEditor section={section} opp={values} contacts={pickerContacts} />;
  const amount = o.value_status === "confirmed" ? o.confirmed_value : o.estimated_value;

  // Phase 6: proposals, the records delivered from this opportunity, and its bookings.
  const [{ data: props }, { data: projects }, { data: agreements }, { data: orgClients }] = await Promise.all([
    supabase.from("proposals").select("id, reference, status, current_version, declined_reason, updated_at").eq("opportunity_id", id).is("archived_at", null).order("updated_at", { ascending: false }),
    supabase.from("projects").select("id, title, status, proposal_id").eq("opportunity_id", id),
    supabase.from("service_agreements").select("id, name, status").eq("opportunity_id", id),
    supabase.from("profiles").select("id, full_name, company_name, email").eq("organization_id", o.organization_id).eq("role", "client"),
  ]);
  const clientIds = (orgClients ?? []).map((c) => c.id as string);
  const { data: bookingRows } = clientIds.length
    ? await supabase.from("bookings").select("id, title, status, scheduled_at, client_id, opportunity_id").in("client_id", clientIds).order("created_at", { ascending: false }).limit(200)
    : { data: [] as { id: string; title: string; status: string; scheduled_at: string | null; client_id: string; opportunity_id: string | null }[] };
  const linkedBookings = (bookingRows ?? []).filter((b) => b.opportunity_id === id || !b.opportunity_id);
  // R22: a read-only view of the Capture Films quotations of the bookings linked to this opportunity.
  const linkedIds = linkedBookings.filter((b) => b.opportunity_id === id).map((b) => b.id);
  const { data: quoteRows } = linkedIds.length
    ? await supabase.from("quote_requests").select("id, reference, booking_id, currency, estimate_ugx, estimate_usd, created_at")
        .in("booking_id", linkedIds).order("created_at", { ascending: false })
    : { data: [] as { id: string; reference: string; booking_id: string; currency: string; estimate_ugx: number | null; estimate_usd: number | null; created_at: string }[] };
  const { data: quoteReviews } = (quoteRows ?? []).length
    ? await supabase.from("quote_reviews").select("quote_request_id, final_amount, final_currency, created_at")
        .in("quote_request_id", (quoteRows ?? []).map((q) => q.id)).order("created_at", { ascending: false })
    : { data: [] as { quote_request_id: string; final_amount: number; final_currency: string; created_at: string }[] };
  const latestReview = new Map<string, { final_amount: number; final_currency: string }>();
  for (const r of quoteReviews ?? []) if (!latestReview.has(r.quote_request_id)) latestReview.set(r.quote_request_id, r);
  const latestSent = (props ?? []).find((x) => x.status === "sent");
  const accepted = (props ?? []).find((x) => x.status === "accepted");
  const declined = (props ?? []).find((x) => x.status === "declined");
  let offer: Parameters<typeof OpportunityOffer>[0]["offer"] | null = null;
  if (isOpen && accepted) {
    const { data: av } = await supabase.from("proposal_versions").select("total").eq("proposal_id", accepted.id).eq("version", accepted.current_version).maybeSingle();
    const { data: ap } = await supabase.from("proposals").select("currency").eq("id", accepted.id).maybeSingle();
    if (av?.total !== null && av?.total !== undefined && ap) offer = { kind: "won", reference: accepted.reference, total: Number(av.total), currency: ap.currency };
  } else if (isOpen && latestSent && stagePosition(o.stage) < stagePosition("proposal_submitted")) {
    offer = { kind: "submitted", reference: latestSent.reference };
  } else if (isOpen && declined && !latestSent && !(props ?? []).some((x) => ["draft", "in_review", "approved"].includes(x.status))) {
    offer = { kind: "lost", reference: declined.reference, declineReason: declined.declined_reason };
  }

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/pipeline" className="ux-back">← Sales pipeline</Link>
      <PageHeader
        eyebrow={`Opportunity ${o.reference} · ${businessLabel(o.business)}`}
        title={o.title}
        description={
          <span className="ux-marks">
            <StatusMark tone={OUTCOME_TONE[o.outcome] ?? "neutral"}>{stageLabel(o.stage)}</StatusMark>
            {o.outcome !== "open" && o.outcome_reason ? <span>{reasonLabel(o.outcome, o.outcome_reason)}</span> : null}
            {isOpen ? <span className="ux-muted">Stage {stagePosition(o.stage)} of 9</span> : null}
          </span>
        }
        actions={
          <>
            {isOpen ? (
              <MoveButton id={id} reference={o.reference} stage={o.stage}
                moves={moves.map((m) => ({ to_stage: m.to_stage, kind: m.kind, note_required: m.note_required }))}
                value={{ amount: amount === null ? null : Number(amount), currency: o.currency }} trigger="Change stage" />
            ) : null}
            {!isOpen && isAdmin ? <ReopenButton id={id} reference={o.reference} previous={lastClose?.from_stage ?? null} /> : null}
          </>
        }
      />

      {o.outcome === "won" && org ? (
        <RelationshipPrompt orgId={org.id} orgName={org.name} business={o.business}
          current={rel?.relationship_status ?? null} accountOwnerId={rel?.account_owner_id ?? null} notes={rel?.notes ?? null} />
      ) : null}
      {o.outcome === "won" ? (
        <div className="ux-notice">
          Won on {formatDay(o.actual_close_on)}. Nothing was created automatically, and no invoice or revenue was recorded.
          {" "}An administrator creates draft delivery records from an accepted proposal.
        </div>
      ) : null}
      {offer ? <OpportunityOffer opportunityId={id} offer={offer} /> : null}
      {!isOpen && !isAdmin ? (
        <div className="ux-notice">This opportunity is closed. Only an administrator can reopen it.</div>
      ) : null}
      {!isOpen && followUp && followUp.open_count > 0 ? (
        <div className="ux-notice" role="status">
          <b>{followUp.open_count} follow-up{followUp.open_count === 1 ? " is" : "s are"} still planned</b> although this opportunity is closed.
          They were left open on purpose: complete, cancel or reschedule each one from the activities below.
        </div>
      ) : null}

      {isOpen ? (
        <div className="ux-notice ux-nextaction">
          <div>
            <span className="ux-muted" style={{ fontSize: 12 }}>Next action · {o.owner_id ? who(o.owner_id) : "No owner yet"}</span>
            <b>{o.next_action ?? "No next action recorded"}</b>
            {o.next_action_on ? (
              <span className={actionOverdue ? "ux-overdue" : "ux-muted"} style={{ fontSize: 13 }}>
                {actionOverdue ? "Overdue since " : "Due "}{formatDay(o.next_action_on)}
              </span>
            ) : <span className="ux-muted" style={{ fontSize: 13 }}>No date set</span>}
          </div>
          <SectionEditor section="next" opp={values} trigger="Update" triggerClass="ux-btn ux-btn--secondary ux-btn--sm" />
        </div>
      ) : null}
      {isOpen ? (
        <div className="ux-notice ux-nextaction">
          <div>
            <span className="ux-muted" style={{ fontSize: 12 }}>Next follow-up</span>
            <NextFollowUpLine s={followUp} now={new Date()} />
          </div>
        </div>
      ) : null}

      {next ? (
        nextGaps.length === 0 ? (
          <div className="ux-notice ux-notice--ok">Ready for {stageLabel(next.to_stage)}.</div>
        ) : (
          <div className="ux-notice"><b>Before {stageLabel(next.to_stage)}, record:</b> {nextGaps.map((g) => STAGE_GAPS[g] ?? g).join("; ")}.</div>
        )
      ) : null}

      <Section title="Organisation and contact">
        <dl className="ux-dl">
          <Row label="Organisation" value={org ? <><Link href={`/admin/organisations/${org.id}`}>{org.name}</Link>{org.district ? ` · ${org.district}` : ""}</> : null} />
          <Row label="Primary contact" value={contact ? (
            <>{contact.full_name}{contact.job_title ? `, ${contact.job_title}` : ""}
              <span className="ux-cell-sub">{[contact.email, contact.phone].filter(Boolean).join(" · ")}</span></>
          ) : null} action={edit("contact")} />
        </dl>
      </Section>

      <Section title="Source lead">
        {lead ? (
          <dl className="ux-dl">
            <Row label="Lead" value={<><Link href={`/admin/qualification/${lead.id}`}>{lead.reference}</Link> · {lead.title}</>} />
            <Row label="Status and fit" value={
              <span className="ux-marks">
                <span>{labelOf(LEAD_STATUSES, lead.status)}</span>
                <StatusMark tone={FIT_TONE[lead.fit_band_effective] ?? "neutral"}>{FIT_BAND_LABELS[lead.fit_band_effective as FitBand] ?? lead.fit_band_effective}</StatusMark>
              </span>
            } />
            <Row label="Website enquiry" value={lead.enquiry_id ? <Link href="/admin/leads">Kept with the lead</Link> : <span className="ux-muted">Not from the website</span>} />
          </dl>
        ) : <p className="ux-muted" style={{ margin: 0 }}>The source lead is not available.</p>}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>The lead's fit and source are shown live from the lead; this opportunity keeps its own details.</p>
      </Section>

      <Section title="What they need" aside={edit("details")}>
        {o.description ? <p style={{ whiteSpace: "pre-line", margin: 0 }}>{o.description}</p> : <p className="ux-muted" style={{ margin: 0 }}>Not described yet.</p>}
      </Section>

      <Section title="Commercial value" aside={isOpen ? <ValueEditor id={id} value={{
        value_status: o.value_status, currency: o.currency,
        estimated_value: o.estimated_value === null ? null : Number(o.estimated_value),
        confirmed_value: o.confirmed_value === null ? null : Number(o.confirmed_value),
      }} /> : undefined}>
        <dl className="ux-dl">
          <Row label="Status" value={labelOf(VALUE_STATUSES, o.value_status)} />
          {o.estimated_value !== null ? <Row label="Estimate" value={formatMoney(o.estimated_value, o.currency)} /> : null}
          {o.confirmed_value !== null ? <Row label={o.outcome === "won" ? "Won value" : "Agreed value"} value={formatMoney(o.confirmed_value, o.currency)} /> : null}
          {o.outcome === "lost" && amount !== null ? <Row label="Lost value" value={formatMoney(amount, o.currency)} /> : null}
        </dl>
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>An estimate of possible business, not revenue. Values are never converted between UGX and USD.</p>
      </Section>

      <Section title="Dates" aside={isOpen ? edit("close") : undefined}>
        <dl className="ux-dl">
          <Row label="Expected close" value={o.expected_close_on ? <span className={closeLate ? "ux-overdue" : undefined}>{closeLate ? "Past · " : ""}{formatDay(o.expected_close_on)}</span> : null} />
          {o.actual_close_on ? <Row label="Closed" value={`${formatDay(o.actual_close_on)} · recorded by ${who(o.closed_by)}`} /> : null}
          <Row label="Opened" value={`${fmtTime(o.created_at)} by ${who(o.created_by)}`} />
        </dl>
      </Section>

      <Section title="Ownership">
        <dl className="ux-dl">
          <Row label="Accountable owner" value={o.owner_id ? who(o.owner_id) : <span className="ux-muted">Not assigned</span>}
            action={<OwnerEditor id={id} ownerId={o.owner_id} people={people} isAdmin={isAdmin} currentUserId={user.id} stage={o.stage} />} />
          <Row label="Collaborators" value={collaboratorIds.length ? collaboratorIds.map(who).join(", ") : <span className="ux-muted">None</span>}
            action={<CollaboratorsEditor id={id} ownerId={o.owner_id} value={collaboratorIds} people={people} />} />
        </dl>
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>
          {isAdmin ? "Administrators can reassign the owner." : "Staff can claim an opportunity with no owner; only an administrator can reassign one."} Collaborators get no extra permissions.
        </p>
      </Section>

      {o.outcome !== "open" ? (
        <Section title="Outcome">
          <dl className="ux-dl">
            <Row label="Result" value={stageLabel(o.stage)} />
            <Row label="Reason" value={reasonLabel(o.outcome, o.outcome_reason)} />
            {o.outcome_note ? <Row label="Note" value={<span style={{ whiteSpace: "pre-line" }}>{o.outcome_note}</span>} /> : null}
          </dl>
        </Section>
      ) : (
        <Section title="Stage requirements">
          <p className="ux-muted" style={{ margin: "0 0 8px", fontSize: 13 }}>These are checked by the database whenever the stage changes.</p>
          <div>
            {["discovery", "needs_confirmed", "proposal_submitted", "won"].map((s) => (
              <div key={s} className="ux-row ux-row--plain">
                <span className="ux-row-main">{stageLabel(s)}{s === "won" ? "" : " onwards"}<small>{stageRequirements(s).join("; ")}</small></span>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="Notes" aside={edit("notes")}>
        {o.notes ? <p style={{ whiteSpace: "pre-line", margin: 0 }}>{o.notes}</p> : <p className="ux-muted" style={{ margin: 0 }}>No notes yet.</p>}
      </Section>

      <RelatedTenders supabase={supabase} column="related_opportunity_id" ids={[id]} title="Related tenders" />

      <RelatedProposals supabase={supabase} by={{ opportunity: id }} canAdd={isOpen && !org?.archived_at} defaultCurrency={o.currency}
        empty="No proposals yet. Add a quotation or proposal when the price is ready." />

      <Section title="Delivery">
        <dl className="ux-dl">
          <div><dt>Projects</dt><dd>{(projects ?? []).length ? (projects ?? []).map((x) => (
            <span key={x.id} style={{ display: "block" }}><Link href={`/admin/projects/${x.id}`}>{x.title}</Link> · {x.status}</span>
          )) : <span className="ux-muted">None yet</span>}</dd></div>
          {isAdmin ? <div><dt>Agreements</dt><dd>{(agreements ?? []).length ? (agreements ?? []).map((x) => (
            <span key={x.id} style={{ display: "block" }}><Link href={`/admin/agreements/${x.id}`}>{x.name}</Link> · {x.status}</span>
          )) : <span className="ux-muted">None yet</span>}</dd></div> : null}
          <div><dt>Bookings</dt><dd>
            {linkedBookings.length ? (
              <BookingLinker opportunityId={id} bookings={linkedBookings.map((b) => ({
                id: b.id, linked: b.opportunity_id === id,
                label: `${b.title} · ${b.status}${b.scheduled_at ? ` · ${formatDay(String(b.scheduled_at).slice(0, 10))}` : ""}`,
              }))} />
            ) : <span className="ux-muted">No bookings from this organisation&apos;s client accounts</span>}
          </dd></div>
          {(quoteRows ?? []).length ? <div><dt>Booking quotations</dt><dd>
            {(quoteRows ?? []).map((q) => {
              const est = q.currency === "USD" ? q.estimate_usd : q.estimate_ugx;
              const rev = latestReview.get(q.id);
              return (
                <span key={q.id} style={{ display: "block" }}>
                  <Link href={`/admin/bookings/${q.booking_id}`}>{q.reference}</Link>
                  {est !== null && est !== undefined ? <> · estimate {formatMoney(Number(est), q.currency)}</> : null}
                  {rev ? <> · reviewed {formatMoney(Number(rev.final_amount), rev.final_currency)}</> : <span className="ux-muted"> · not reviewed</span>}
                </span>
              );
            })}
            <span className="ux-muted" style={{ display: "block", fontSize: 12 }}>Read only. Quotations are reviewed on each booking.</span>
          </dd></div> : null}
        </dl>
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>
          Projects and agreements link here only through a proposal&apos;s handover. Linking a booking changes nothing else on it.
        </p>
      </Section>

      <ActivitySection
        supabase={supabase} people={people} userId={user.id} kind="opportunity" id={id} organisationId={o.organization_id}
        preset={{ organization_id: o.organization_id, opportunities: [id], leads: [o.sales_lead_id], contacts: o.contact_id ? [o.contact_id] : [], business: o.business }}
        canAdd={!org?.archived_at}
        note="Activities never change this opportunity's stage, value or outcome. Its stage history is kept separately below."
      />

      <Section title="History">
        {(history ?? []).length === 0 ? <EmptyState title="No history yet" /> : (
          <div>
            {(history ?? []).map((h) => (
              <div key={h.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  {historyLabel(h, who)}
                  <small>{who(h.actor_id)}{h.note ? ` · ${h.note}` : ""}</small>
                </span>
                <span className="ux-row-end ux-muted">{fmtTime(h.created_at)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>History cannot be edited or deleted.</p>
      </Section>
    </div>
  );
}

type H = {
  event: string; from_stage: string | null; to_stage: string | null; reason: string | null;
  from_value_status: string | null; to_value_status: string | null; from_estimated: number | null; to_estimated: number | null;
  from_confirmed: number | null; to_confirmed: number | null; from_currency: string | null; to_currency: string | null;
  from_owner: string | null; to_owner: string | null; from_date: string | null; to_date: string | null; collaborator_id: string | null;
};

function valueText(status: string | null, est: number | null, conf: number | null, cur: string | null): string {
  if (!status || status === "unknown") return "not known";
  if (status === "confirmed") return `${formatMoney(conf, cur)} agreed`;
  return `${formatMoney(est, cur)} estimate`;
}

function historyLabel(h: H, who: (id: string | null) => string): string {
  const outcome = h.to_stage === "won" ? "won" : h.to_stage === "lost" ? "lost" : h.to_stage === "closed" ? "closed" : "open";
  switch (h.event) {
    case "created": return "Opportunity created from the qualified lead";
    case "stage_changed":
      return `${stageLabel(h.from_stage)} → ${stageLabel(h.to_stage)}${h.reason ? ` (${reasonLabel(outcome, h.reason)})` : ""}`;
    case "reopened": return `Reopened: ${stageLabel(h.from_stage)} → ${stageLabel(h.to_stage)}`;
    case "value_changed":
      return `Value: ${valueText(h.from_value_status, h.from_estimated, h.from_confirmed, h.from_currency)} → ${valueText(h.to_value_status, h.to_estimated, h.to_confirmed, h.to_currency)}`;
    case "owner_changed": return h.from_owner ? `Owner: ${who(h.from_owner)} → ${who(h.to_owner)}` : `Owner: ${who(h.to_owner)}`;
    case "close_date_changed": return `Expected close: ${h.from_date ? formatDay(h.from_date) : "not set"} → ${h.to_date ? formatDay(h.to_date) : "not set"}`;
    case "collaborator_added": return `Collaborator added: ${who(h.collaborator_id)}`;
    case "collaborator_removed": return `Collaborator removed: ${who(h.collaborator_id)}`;
    default: return h.event;
  }
}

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
