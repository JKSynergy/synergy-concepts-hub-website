import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { EmptyState, PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid } from "@/lib/organisations/validate";
import { businessLabel } from "@/lib/business-units";
import { loadSummaries } from "@/lib/activities/load";
import {
  BANDS, CRITERIA, CRITERION_LABELS, HISTORY_LABELS, NO_BID_VALUE_TYPES, PRE_SUBMISSION, RATING_LABELS, TERMINAL, documentCategoryLabel,
  isKnockout, libraryTypeLabel, methodLabel, reasonLabel, recommendationLabel, requirementCategoryLabel, requirementStatusLabel,
  sourceLabel, statusLabel, statusTone, teamRoleLabel, typeLabel, valueBasisLabel, winFactorLabel, type Band,
} from "@/lib/tenders/vocab";
import { closesState, deadlineState, expiryState, formatDay, formatMoment, suggestFollowUps, todayInKampala } from "@/lib/tenders/dates";
import { assessmentGaps, readiness } from "@/lib/tenders/assessment";
import { formatMoney } from "@/lib/tenders/values";
import ActivitySection from "../../activities/activity-section";
import RelatedProposals from "../../proposals/related-proposals";
import { NextFollowUpLine } from "../../activities/timeline";
import { RelationshipPrompt } from "../../pipeline/opportunity-editors";
import {
  AddLinkButton, ApproveButton, ArchiveButton, ArchiveDocumentButton, AssessmentEditor, AttachLibraryButton, BusinessesEditor,
  DecideButton, DetailsEditor, DownloadButton, MoveButton, OutcomeButton, OwnerEditor, PlanFollowUpsButton, RecommendButton,
  RemoveRequirementButton, ReopenButton, RequirementEditor, RestoreButton, SubmitButton, SubmittedCopyToggle, TeamEditor,
  UploadDocumentButton, type TenderValues,
} from "../tender-editors";

const sizeText = (n: number | null) => (n === null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export default async function TenderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const { data: t } = await supabase.from("tenders").select("*").eq("id", id).single();
  if (!t) notFound();

  const [people, { data: org }, { data: contacts }, { data: biz }, { data: team }, { data: items }, { data: reqs }, { data: docs },
    { data: history }, { data: leads }, { data: opps }, { data: libraryRows }, { data: summary }] = await Promise.all([
    loadTeam(supabase),
    supabase.from("organizations").select("id, name, district, sector, archived_at, merged_into_id").eq("id", t.organization_id).single(),
    supabase.from("organization_contacts").select("id, full_name, job_title, email, phone, archived_at").eq("organization_id", t.organization_id).order("full_name"),
    supabase.from("tender_businesses").select("business, is_lead, services").eq("tender_id", id).is("removed_at", null),
    supabase.from("tender_team").select("profile_id, team_role").eq("tender_id", id).is("removed_at", null),
    supabase.from("tender_assessment_items").select("criterion, rating, note, rated_by, rated_at").eq("tender_id", id),
    supabase.from("tender_requirements").select("*").eq("tender_id", id).is("removed_at", null).order("position").order("created_at"),
    supabase.from("tender_documents").select("*").eq("tender_id", id).order("uploaded_at"),
    supabase.from("tender_history").select("*").eq("tender_id", id).order("created_at", { ascending: false }).limit(200),
    supabase.from("sales_leads").select("id, reference, title").eq("organization_id", t.organization_id).order("created_at", { ascending: false }).limit(200),
    supabase.from("opportunities").select("id, reference, title").eq("organization_id", t.organization_id).order("created_at", { ascending: false }).limit(200),
    supabase.from("company_documents").select("id, doc_type, title, business, expires_on, version_no, version_of, superseded_at, archived_at, storage_path, original_name, mime_type, size_bytes").order("uploaded_at"),
    supabase.rpc("tender_summaries", { p_ids: [id] }),
  ]);

  const personName = new Map(people.map((p) => [p.id, p.name]));
  const who = (pid: string | null) => (pid ? personName.get(pid) ?? "A former team member" : "System");
  const now = new Date();
  const today = todayInKampala(now);
  const open = !TERMINAL.has(t.status) && !t.archived_at;
  const editor = isAdmin || t.owner_id === user.id || (team ?? []).some((m) => m.profile_id === user.id);
  const canEdit = open && editor;
  const s = ((summary ?? []) as { band: string; mandatory_total: number; mandatory_ready: number; expiring_attachments: number }[])[0];
  const band = (s?.band ?? "insufficient") as Band;
  const ready = readiness(Number(s?.mandatory_total ?? 0), Number(s?.mandatory_ready ?? 0));
  const deadline = PRE_SUBMISSION.has(t.status) ? deadlineState(t.submission_deadline_at, "Submission", now) : null;
  const clarif = PRE_SUBMISSION.has(t.status) ? closesState(t.clarification_deadline_at, "Clarifications", now) : null;
  const lead = (biz ?? []).find((b) => b.is_lead)?.business ?? null;
  const contact = (contacts ?? []).find((c) => c.id === t.contact_id) ?? null;
  const library = libraryRows ?? [];
  const libById = new Map(library.map((d) => [d.id, d]));
  const currentLibrary = library.filter((d) => !d.superseded_at && !d.archived_at);
  const activeDocs = (docs ?? []).filter((d) => !d.archived_at);
  const archivedDocs = (docs ?? []).filter((d) => d.archived_at);
  const latestInChain = new Map<string, number>();
  for (const d of activeDocs) { const root = d.version_of ?? d.id; latestInChain.set(root, Math.max(latestInChain.get(root) ?? 0, d.version_no)); }
  const reqOptions = (reqs ?? []).map((r) => ({ id: r.id, label: `${requirementCategoryLabel(r.category)}: ${r.description}` }));
  const reqLabel = new Map(reqOptions.map((r) => [r.id, r.label]));
  const gaps = assessmentGaps((items ?? []) as { criterion: string; rating: string; note: string | null }[], t.recommendation);
  const followUp = (await loadSummaries(supabase, "tender", [id])).get(id);
  const suggestions = suggestFollowUps(t, now);
  const { data: rel } = t.status === "awarded" && lead && isAdmin
    ? await supabase.from("organization_businesses").select("relationship_status, account_owner_id, notes").eq("organization_id", t.organization_id).eq("business_code", lead).maybeSingle()
    : { data: null };
  const values: TenderValues = t as TenderValues;
  const { data: approvedProps } = await supabase.from("proposals").select("id, reference, currency, current_version, status")
    .eq("tender_id", id).in("status", ["approved", "sent"]).is("archived_at", null).limit(1);
  const ap = (approvedProps ?? [])[0];
  const { data: apv } = ap ? await supabase.from("proposal_versions").select("total").eq("proposal_id", ap.id).eq("version", ap.current_version).maybeSingle() : { data: null };
  const approvedTotal = ap && apv?.total !== null && apv?.total !== undefined ? { reference: ap.reference as string, total: Number(apv.total), currency: ap.currency as string } : null;
  const locked = ["approved", "submitted", "evaluation"].includes(t.status);
  const submittedLocked = Boolean(t.submitted_at);

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/tenders" className="ux-back">← Tenders and RFQs</Link>
      <PageHeader
        eyebrow={`${typeLabel(t.tender_type)} · ${t.reference}${t.issuer_reference ? ` · ${t.issuer_reference}` : ""}`}
        title={t.title}
        description={
          <span className="ux-marks">
            <StatusMark tone={statusTone(t.status)}>{statusLabel(t.status)}</StatusMark>
            {t.status_reason ? <span>{reasonLabel(t.status, t.status_reason)}</span> : null}
            {t.archived_at ? <StatusMark tone="neutral">Archived</StatusMark> : null}
            {deadline ? <span className={deadline.tone === "passed" || deadline.tone === "today" ? "ux-overdue" : "ux-muted"}>{deadline.text}</span> : null}
            {PRE_SUBMISSION.has(t.status) ? <span className="ux-muted">{ready.label}</span> : null}
            <span className="ux-muted">Owner: {t.owner_id ? who(t.owner_id) : "not assigned"}</span>
          </span>
        }
        actions={
          <>
            {canEdit ? <MoveButton id={id} reference={t.reference} status={t.status} isAdmin={isAdmin} /> : null}
            {canEdit && isAdmin && t.status === "decision_pending" ? <DecideButton id={id} selfDecision={t.owner_id === user.id} /> : null}
            {canEdit && isAdmin && t.status === "internal_review" ? (
              <ApproveButton id={id} selfApproval={t.owner_id === user.id} needsBid={!NO_BID_VALUE_TYPES.has(t.tender_type)} />
            ) : null}
            {canEdit && t.status === "approved" ? <SubmitButton id={id} method={t.submission_method} /> : null}
            {canEdit && (t.status === "submitted" || t.status === "evaluation") ? (
              <OutcomeButton id={id} tenderType={t.tender_type} hasBid={t.bid_value !== null} bidCurrency={t.bid_currency} today={today} />
            ) : null}
            {isAdmin && TERMINAL.has(t.status) && !t.archived_at ? <ReopenButton id={id} /> : null}
            {isAdmin && t.archived_at ? <RestoreButton id={id} /> : null}
          </>
        }
      />

      {t.archived_at ? <div className="ux-notice">Archived {formatMoment(t.archived_at)}: {t.archive_reason}. Nothing can change until an administrator restores it.</div> : null}
      {!editor && open ? <div className="ux-notice">You can read this tender. Only its owner, its team or an administrator can change it.</div> : null}
      {t.status === "decision_pending" && !isAdmin ? <div className="ux-notice">Awaiting an administrator's bid decision.</div> : null}
      {t.status === "internal_review" && !isAdmin ? <div className="ux-notice">Awaiting an administrator's approval to submit.</div> : null}
      {/* Plan §6.2 / T21 / Q5: on award an administrator is prompted; nothing changes unless they choose to. */}
      {t.status === "awarded" && lead && org && isAdmin ? (
        <RelationshipPrompt orgId={org.id} orgName={org.name} business={lead}
          current={rel?.relationship_status ?? null} accountOwnerId={rel?.account_owner_id ?? null} notes={rel?.notes ?? null} />
      ) : null}
      {t.status === "awarded" ? (
        <div className="ux-notice">
          {t.tender_type === "supplier_registration" ? `Registered supplier${t.registration_valid_until ? ` until ${formatDay(t.registration_valid_until)}` : ""}. ` : "Awarded. "}
          Nothing was created automatically: no client account, project, invoice, agreement or relationship change. {isAdmin ? "You decide on the relationship above." : "An administrator decides whether to record the relationship."}
        </div>
      ) : null}
      {s?.expiring_attachments ? <div className="ux-notice ux-overdue">{s.expiring_attachments} attached company document(s) expire before the submission deadline.</div> : null}

      {open ? (
        <div className="ux-notice ux-nextaction">
          <div>
            <span className="ux-muted" style={{ fontSize: 12 }}>Next follow-up</span>
            <NextFollowUpLine s={followUp} now={now} />
          </div>
          {canEdit ? <PlanFollowUpsButton tenderId={id} suggestions={suggestions} /> : null}
        </div>
      ) : null}

      <Section title="Key dates" aside={canEdit ? <DetailsEditor id={id} section="dates" t={values} /> : undefined}>
        <dl className="ux-dl">
          <Row label="Submission deadline" value={t.submission_deadline_at ? <>{formatMoment(t.submission_deadline_at)} Kampala{deadline ? <span className="ux-cell-sub">{deadline.text}</span> : null}</> : null} />
          <Row label="Clarifications close" value={t.clarification_deadline_at ? <>{formatMoment(t.clarification_deadline_at)}{clarif ? <span className="ux-cell-sub">{clarif.text}</span> : null}</> : null} />
          <Row label="Site visit" value={t.site_visit_at ? `${formatMoment(t.site_visit_at)}${t.site_visit_mandatory ? " · mandatory" : ""}` : null} />
          <Row label="Internal review by" value={t.internal_review_due_on ? formatDay(t.internal_review_due_on) : null} />
          <Row label="Submission" value={[methodLabel(t.submission_method), t.submission_address].filter(Boolean).join(" · ") || null} />
          <Row label="Bid opening" value={t.opening_at ? formatMoment(t.opening_at) : null} />
          <Row label="Bid validity" value={t.bid_validity_days ? `${t.bid_validity_days} days` : null} />
          <Row label="Expected decision" value={t.expected_decision_on ? formatDay(t.expected_decision_on) : null} />
          <Row label="Published" value={t.published_on ? formatDay(t.published_on) : null} />
        </dl>
      </Section>

      <Section title="Issuer and details" aside={canEdit ? <DetailsEditor id={id} section="summary" t={values} locked={locked}
        contacts={(contacts ?? []).filter((c) => !c.archived_at || c.id === t.contact_id).map((c) => ({ id: c.id, label: c.job_title ? `${c.full_name}, ${c.job_title}` : c.full_name }))}
        leads={(leads ?? []).map((l) => ({ id: l.id, label: `${l.reference} · ${l.title}` }))}
        opportunities={(opps ?? []).map((o) => ({ id: o.id, label: `${o.reference} · ${o.title}` }))} /> : undefined}>
        <dl className="ux-dl">
          <Row label="Issuer" value={org ? <><Link href={`/admin/organisations/${org.id}`}>{org.name}</Link>{org.district ? ` · ${org.district}` : ""}</> : null} />
          <Row label="Contact" value={contact ? <><Link href={`/admin/contacts/${contact.id}`}>{contact.full_name}</Link>{contact.job_title ? `, ${contact.job_title}` : ""}
            <span className="ux-cell-sub">{[contact.email, contact.phone].filter(Boolean).join(" · ")}</span></> : null} />
          <Row label="Source" value={<>{sourceLabel(t.source)}{t.source_detail ? ` · ${t.source_detail}` : ""}{t.source_url ? <> · <a href={t.source_url} rel="noopener noreferrer nofollow">Notice link</a></> : null}</>} />
          <Row label="Location" value={[t.location, t.district].filter(Boolean).join(", ") || null} />
          <Row label="Related lead" value={t.origin_lead_id ? <Link href={`/admin/qualification/${t.origin_lead_id}`}>{(leads ?? []).find((l) => l.id === t.origin_lead_id)?.reference ?? "Lead"}</Link> : null} />
          <Row label="Related opportunity" value={t.related_opportunity_id ? <Link href={`/admin/pipeline/${t.related_opportunity_id}`}>{(opps ?? []).find((o) => o.id === t.related_opportunity_id)?.reference ?? "Opportunity"}</Link> : null} />
        </dl>
        {t.description ? <p style={{ whiteSpace: "pre-line", margin: "10px 0 0" }}>{t.description}</p> : null}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>The related lead and opportunity are context only: nothing on them changes when this tender moves.</p>
      </Section>

      <Section title="Businesses and team">
        <dl className="ux-dl">
          <Row label="Businesses" value={(biz ?? []).map((b) => `${businessLabel(b.business)}${b.is_lead ? " (lead)" : ""}${b.services ? `: ${b.services}` : ""}`).join("; ")}
            action={canEdit && ["identified", "screening", "assessing", "decision_pending", "preparing", "internal_review"].includes(t.status)
              ? <BusinessesEditor id={id} current={(biz ?? []) as { business: string; is_lead: boolean; services: string | null }[]} /> : undefined} />
          <Row label="Owner" value={t.owner_id ? who(t.owner_id) : <span className="ux-muted">Not assigned</span>}
            action={open && (isAdmin || t.owner_id === user.id) ? <OwnerEditor id={id} ownerId={t.owner_id} people={people} /> : undefined} />
          <Row label="Team" value={(team ?? []).length ? (team ?? []).map((m) => `${who(m.profile_id)} (${teamRoleLabel(m.team_role)})`).join(", ") : <span className="ux-muted">Nobody else yet</span>}
            action={open && (isAdmin || t.owner_id === user.id) ? <TeamEditor id={id} ownerId={t.owner_id} team={(team ?? []) as { profile_id: string; team_role: string }[]} people={people} /> : undefined} />
        </dl>
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>A business can take part without any relationship with the issuer. No relationship is created or changed here.</p>
      </Section>

      <Section title={`Assessment · ${BANDS[band]?.label ?? band}`} aside={canEdit && ["identified", "screening", "assessing"].includes(t.status) ? (
        <span style={{ display: "inline-flex", gap: 10 }}>
          <AssessmentEditor id={id} items={(items ?? []) as { criterion: string; rating: string; note: string | null }[]} />
          {t.status === "assessing" ? <RecommendButton id={id} band={band} /> : null}
        </span>) : undefined}>
        <p className="ux-muted" style={{ margin: "0 0 8px", fontSize: 13 }}>{BANDS[band]?.hint} The band is a guide; an administrator decides.</p>
        <div>
          {CRITERIA.map((c) => {
            const it = (items ?? []).find((i) => i.criterion === c);
            return (
              <div key={c} className="ux-row ux-row--plain">
                <span className="ux-row-main">{CRITERION_LABELS[c]}{isKnockout(c) ? " (knockout)" : ""}{it?.note ? <small>{it.note}</small> : null}</span>
                <span className={`ux-row-end${it?.rating === "fail" || it?.rating === "weak" ? " ux-overdue" : it ? "" : " ux-muted"}`}>{it ? RATING_LABELS[it.rating] : "Not rated"}</span>
              </div>
            );
          })}
        </div>
        <dl className="ux-dl" style={{ marginTop: 10 }}>
          <Row label="Recommendation" value={t.recommendation ? <>{recommendationLabel(t.recommendation)} · {who(t.recommended_by)}<span className="ux-cell-sub">{t.recommendation_note}</span></> : null} />
          <Row label="Decision" value={t.decision ? <>{t.decision === "bid" ? "Bid" : "No bid"} · {who(t.decided_by)}{t.decided_at ? `, ${formatMoment(t.decided_at)}` : ""}
            {t.decided_by_owner ? <> <StatusMark tone="warning">Self-decided</StatusMark></> : null}
            <span className="ux-cell-sub">{t.decision_note}</span></> : null} />
        </dl>
        {t.status === "assessing" && gaps.length ? <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>Before the decision: {gaps.join("; ")}.</p> : null}
      </Section>

      <Section title={`Requirements checklist · ${ready.label}`} aside={canEdit && ["identified", "screening", "assessing", "decision_pending", "preparing", "internal_review"].includes(t.status)
        ? <RequirementEditor tenderId={id} people={people} isAdmin={isAdmin} /> : undefined}>
        {(reqs ?? []).length === 0 ? <p className="ux-muted" style={{ margin: 0 }}>No requirements recorded yet. List what the issuer asks for: documents, forms, securities or bonds, site visits.</p> : (
          <div>
            {(reqs ?? []).map((r) => (
              <div key={r.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  {r.description}{r.mandatory ? "" : " (optional)"}
                  <small>{requirementCategoryLabel(r.category)}{r.assignee_id ? ` · ${who(r.assignee_id)}` : ""}{r.due_on ? ` · due ${formatDay(r.due_on)}` : ""}{r.status_note ? ` · ${r.status_note}` : ""}</small>
                </span>
                <span className="ux-row-end">
                  <StatusMark tone={r.status === "ready" ? "success" : r.status === "waived" || r.status === "not_applicable" ? "neutral" : "warning"}>{requirementStatusLabel(r.status)}</StatusMark>
                  {canEdit && t.status !== "approved" ? <> <RequirementEditor tenderId={id} req={r} people={people} isAdmin={isAdmin} />
                    {isAdmin || !r.mandatory ? <> <RemoveRequirementButton tenderId={id} id={r.id} /></> : null}</> : null}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title={`Documents (${activeDocs.length})`} aside={canEdit ? (
        <span style={{ display: "inline-flex", gap: 10, flexWrap: "wrap" }}>
          <UploadDocumentButton tenderId={id} requirements={reqOptions} submittedLocked={submittedLocked} />
          <AttachLibraryButton tenderId={id} requirements={reqOptions}
            library={currentLibrary.map((d) => ({ id: d.id, label: `${libraryTypeLabel(d.doc_type)} · ${d.title}${d.business ? ` · ${businessLabel(d.business)}` : " · Group"}${d.expires_on ? ` · expires ${formatDay(d.expires_on)}` : ""}` }))} />
          <AddLinkButton tenderId={id} />
        </span>) : undefined}>
        {activeDocs.length === 0 ? <p className="ux-muted" style={{ margin: 0 }}>No documents yet. Upload the notice, addenda and the files you submit.</p> : (
          <div>
            {activeDocs.map((d) => {
              const lib = d.company_document_id ? libById.get(d.company_document_id) : null;
              const superseded = latestInChain.get(d.version_of ?? d.id) !== d.version_no;
              const exp = lib?.expires_on ? expiryState(lib.expires_on, today) : null;
              return (
                <div key={d.id} className="ux-row ux-row--plain">
                  <span className="ux-row-main">
                    {d.title}{d.version_no > 1 || superseded ? ` · v${d.version_no}` : ""}{superseded ? " (superseded)" : ""}
                    <small>
                      {documentCategoryLabel(d.category)}
                      {d.requirement_id ? ` · ${reqLabel.get(d.requirement_id) ?? "requirement"}` : ""}
                      {lib ? ` · company document v${lib.version_no}${exp && exp.tone !== "ok" ? ` · ${exp.text}` : ""}` : ""}
                      {d.original_name ? ` · ${d.original_name}` : ""}{d.size_bytes ? ` · ${sizeText(Number(d.size_bytes))}` : ""}
                      {` · ${who(d.uploaded_by ?? null)}, ${formatMoment(d.uploaded_at)}`}
                      {d.sha256 ? ` · SHA-256 ${String(d.sha256).slice(0, 12)}…` : ""}
                    </small>
                  </span>
                  <span className="ux-row-end" style={{ display: "inline-flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {d.is_submitted_copy ? <StatusMark tone="info">{submittedLocked ? "Submitted copy · frozen" : "Submitted copy"}</StatusMark> : null}
                    {d.external_url ? <a href={d.external_url} rel="noopener noreferrer nofollow">Open link</a> : <DownloadButton kind="tender" id={d.id} />}
                    {canEdit && !submittedLocked && !d.external_url ? <SubmittedCopyToggle id={d.id} value={d.is_submitted_copy} /> : null}
                    {canEdit && d.storage_path && !superseded ? (
                      <UploadDocumentButton tenderId={id} requirements={reqOptions} submittedLocked={submittedLocked} trigger="New version"
                        versionOf={{ id: d.id, category: d.category, title: d.title, requirement_id: d.requirement_id }} />
                    ) : null}
                    {isAdmin && open && !(d.is_submitted_copy && submittedLocked) ? <ArchiveDocumentButton id={d.id} /> : null}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {archivedDocs.length ? (
          <details style={{ marginTop: 8 }}>
            <summary className="ux-muted" style={{ fontSize: 13 }}>Archived documents ({archivedDocs.length})</summary>
            {archivedDocs.map((d) => (
              <div key={d.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">{d.title} · v{d.version_no}<small>Archived {formatMoment(d.archived_at)} · {d.archive_reason}</small></span>
                <span className="ux-row-end">{d.storage_path || d.company_document_id ? <DownloadButton kind="tender" id={d.id} /> : null}</span>
              </div>
            ))}
          </details>
        ) : null}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>Files are private, checked by type and signature, and never deleted. They are not scanned for viruses: open downloads with normal care. Each download is recorded.</p>
      </Section>

      <Section title="Values" aside={canEdit ? <DetailsEditor id={id} section="values" t={values} locked={locked} /> : undefined}>
        <dl className="ux-dl">
          <Row label="Estimated value" value={t.estimated_value !== null ? `${formatMoney(t.estimated_value, t.estimated_currency)} · ${valueBasisLabel(t.value_basis)}` : null} />
          <Row label="Our bid" value={t.bid_value !== null ? formatMoney(t.bid_value, t.bid_currency) : null} />
          <Row label="Expected cost" value={t.expected_cost !== null ? formatMoney(t.expected_cost, t.cost_currency) : null} />
          {t.awarded_value !== null ? <Row label="Awarded value" value={formatMoney(t.awarded_value, t.awarded_currency)} /> : null}
        </dl>
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>Each amount keeps its own currency; nothing is converted or combined. These are bids and estimates, not revenue.</p>
      </Section>

      {t.submission_approved_by || t.submitted_at ? (
        <Section title="Approval and submission">
          <dl className="ux-dl">
            <Row label="Approved" value={t.submission_approved_by ? <>{who(t.submission_approved_by)}{t.submission_approved_at ? `, ${formatMoment(t.submission_approved_at)}` : ""}
              {t.approved_by_owner ? <> <StatusMark tone="warning">Self-approved</StatusMark></> : null}
              {t.approval_note ? <span className="ux-cell-sub">{t.approval_note}</span> : null}</> : null} />
            <Row label="Submitted" value={t.submitted_at ? <>{formatMoment(t.submitted_at)} · {methodLabel(t.submission_method)} · {who(t.submitted_by)}
              {t.submission_deadline_at && new Date(t.submitted_at) > new Date(t.submission_deadline_at) ? <> <StatusMark tone="warning">After the deadline</StatusMark></> : null}
              <span className="ux-cell-sub">{[t.submission_confirmation, t.submission_note].filter(Boolean).join(" · ")}</span></> : null} />
          </dl>
        </Section>
      ) : null}

      {TERMINAL.has(t.status) ? (
        <Section title="Outcome">
          <dl className="ux-dl">
            <Row label="Result" value={statusLabel(t.status)} />
            {t.status_reason ? <Row label="Reason" value={reasonLabel(t.status, t.status_reason)} /> : null}
            {t.outcome_on ? <Row label="Date" value={formatDay(t.outcome_on)} /> : null}
            {t.win_factors?.length ? <Row label="Why we won" value={(t.win_factors as string[]).map(winFactorLabel).join(", ")} /> : null}
            {t.registration_valid_until ? <Row label="Registered until" value={formatDay(t.registration_valid_until)} /> : null}
            {t.status_note ? <Row label="Note" value={<span style={{ whiteSpace: "pre-line" }}>{t.status_note}</span>} /> : null}
          </dl>
        </Section>
      ) : null}

      {/* Phase 6 (plan §9.4): an approved proposal's total may be used as the bid value, by hand,
          through the details editor above; the bid value is never written from a proposal. */}
      {canEdit && t.status === "preparing" && approvedTotal ? (
        <div className="ux-notice">
          {approvedTotal.reference} is approved at {formatMoney(approvedTotal.total, approvedTotal.currency)}.
          {" "}To use it as the bid value, enter it under Values with Edit.
        </div>
      ) : null}
      <RelatedProposals supabase={supabase} by={{ tender: id }} canAdd={canEdit && ["preparing", "internal_review", "approved"].includes(t.status)}
        defaultCurrency={t.bid_currency ?? t.estimated_currency} empty="No proposals yet. Prepare the priced offer here when bidding." />

      <ActivitySection
        supabase={supabase} people={people} userId={user.id} kind="tender" id={id} organisationId={t.organization_id}
        preset={{ organization_id: t.organization_id, tenders: [id], contacts: t.contact_id ? [t.contact_id] : [], business: lead }}
        canAdd={!t.archived_at && !org?.archived_at && !org?.merged_into_id}
        note="Activities never change this tender's status, dates or values."
      />

      <Section title="History" aside={isAdmin && !t.archived_at ? <ArchiveButton id={id} /> : undefined}>
        {(history ?? []).length === 0 ? <EmptyState title="No history yet" /> : (
          <div>
            {(history ?? []).map((h) => (
              <div key={h.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  {historyText(h, who)}
                  <small>{who(h.actor_id)}{h.note ? ` · ${h.note}` : ""}</small>
                </span>
                <span className="ux-row-end ux-muted">{formatMoment(h.created_at)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>History cannot be edited or deleted. Recorded {formatMoment(t.created_at)} by {who(t.created_by)}.</p>
      </Section>
    </div>
  );
}

type H = { event: string; from_status: string | null; to_status: string | null; field: string | null; old_value: unknown; new_value: unknown };

function historyText(h: H, who: (id: string | null) => string): ReactNode {
  const nv = (h.new_value ?? {}) as Record<string, unknown>;
  const label = HISTORY_LABELS[h.event] ?? h.event;
  switch (h.event) {
    case "status_changed": case "reopened": case "submitted": case "outcome_recorded":
      return `${label}: ${statusLabel(h.from_status)} → ${statusLabel(h.to_status)}`;
    case "decided":
      return <>{label}: {h.to_status === "no_bid" ? "no bid" : "bid"}{nv.self_decided ? <> <StatusMark tone="warning">Self-decided</StatusMark></> : null}</>;
    case "approved":
      return <>{label}{nv.self_approved ? <> <StatusMark tone="warning">Self-approved</StatusMark></> : null}</>;
    case "owner_changed":
      return `${label}: ${who((h.old_value as string | null) ?? null)} → ${who((h.new_value as string | null) ?? null)}`;
    case "assessed": {
      // 064 stores { rating, note } for the new and (on a change) the old rating.
      const rating = (v: unknown) => {
        const r = v && typeof v === "object" ? (v as { rating?: unknown }).rating : v;
        return typeof r === "string" ? RATING_LABELS[r] ?? r : null;
      };
      const was = rating(h.old_value);
      return `${label}: ${CRITERION_LABELS[h.field as keyof typeof CRITERION_LABELS] ?? h.field} ${was ? `${was} → ` : ""}${rating(h.new_value) ?? ""}`;
    }
    case "edited":
      return `${label}: ${String(h.field ?? "").replace(/^document:.*/, "submitted copy").replaceAll("_", " ")}`;
    case "team_added": case "team_removed":
      return `${label}: ${who((nv.profile_id as string | undefined) ?? (h.field ?? null))}`;
    default:
      return label;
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
