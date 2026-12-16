import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { EmptyState, PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid } from "@/lib/organisations/validate";
import { businessLabel } from "@/lib/business-units";
import {
  HISTORY_LABELS, STATUS_TONE, TERMINAL, channelLabel, declineLabel, docTypeLabel, statusLabel, withdrawLabel,
} from "@/lib/proposals/vocab";
import { computeTotals, formatAmount, validityState } from "@/lib/proposals/totals";
import { formatMoment, todayInKampala } from "@/lib/tenders/dates";
import { RelationshipPrompt } from "../../pipeline/opportunity-editors";
import {
  ApproveButton, ArchiveButton, CopyPackageButton, DetailsEditor, HandoverButton, LinesEditor, OwnerEditor, ResponseButton,
  RestoreButton, ReturnButton, ReviseButton, RevokeButton, SentButton, SignedCopyDownload, SignedCopyUpload, SubmitButton,
  WithdrawButton, type LineRow, type ProposalValues,
} from "../proposal-editors";

export default async function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const { data: p } = await supabase.from("proposals").select("*").eq("id", id).maybeSingle();
  if (!p) notFound();

  const [people, { data: versions }, { data: history }, { data: org }, { data: contacts }, { data: opp }, { data: tender }, { data: team },
    { data: packages }, { data: projects }] = await Promise.all([
    loadTeam(supabase),
    supabase.from("proposal_versions").select("*").eq("proposal_id", id).order("version", { ascending: false }),
    supabase.from("proposal_history").select("*").eq("proposal_id", id).order("created_at", { ascending: false }).limit(300),
    supabase.from("organizations").select("id, name, district, archived_at, merged_into_id").eq("id", p.organization_id).maybeSingle(),
    supabase.from("organization_contacts").select("id, full_name, job_title, email, archived_at").eq("organization_id", p.organization_id).order("full_name"),
    p.opportunity_id ? supabase.from("opportunities").select("id, reference, title, stage, outcome").eq("id", p.opportunity_id).maybeSingle() : Promise.resolve({ data: null }),
    p.tender_id ? supabase.from("tenders").select("id, reference, title, status, owner_id").eq("id", p.tender_id).maybeSingle() : Promise.resolve({ data: null }),
    p.tender_id ? supabase.from("tender_team").select("profile_id").eq("tender_id", p.tender_id).is("removed_at", null) : Promise.resolve({ data: [] as { profile_id: string }[] }),
    supabase.from("service_packages").select("id, name, currency").is("archived_at", null).order("name"),
    supabase.from("projects").select("id, title, status").eq("proposal_id", id),
  ]);
  const current = (versions ?? []).find((v) => v.version === p.current_version);
  if (!current) notFound();
  const { data: lines } = await supabase.from("proposal_items")
    .select("section, description, detail, quantity, unit, unit_price, kind, position").eq("version_id", current.id).order("position");

  const personName = new Map(people.map((x) => [x.id, x.name]));
  const who = (pid: string | null) => (pid ? personName.get(pid) ?? "A former team member" : "System");
  const today = todayInKampala();
  const terminal = TERMINAL.has(p.status);
  const archived = Boolean(p.archived_at);
  // Same rule as proposal_is_editor: admin; staff, and with a tender linked, its owner or team.
  const editor = isAdmin || !p.tender_id || tender?.owner_id === user.id || (team ?? []).some((m) => m.profile_id === user.id);
  const live = !archived && !terminal;
  const canEditDraft = live && editor && p.status === "draft";
  const frozen = Boolean(current.approved_at);
  const preview = computeTotals((lines ?? []) as LineRow[], current.tax_rate);
  const shownTotal = frozen ? Number(current.total) : preview.total;
  const vs = p.status === "sent" || p.status === "approved" ? validityState(current.valid_until, today) : null;
  const contact = (contacts ?? []).find((c) => c.id === p.contact_id) ?? null;
  const currencyLocked = (versions ?? []).some((v) => v.approved_at);
  const selfApproval = p.owner_id === user.id || p.created_by === user.id;
  const handoverRow = (history ?? []).find((h) => h.event === "handover");
  const createdKinds = new Set((history ?? []).filter((h) => h.event === "delivery_record_created")
    .map((h) => String((h.new_value as { kind?: string } | null)?.kind ?? "")));
  const values: ProposalValues = {
    title: p.title, doc_type: p.doc_type, currency: p.currency, contact_id: p.contact_id, valid_until: current.valid_until,
    summary: current.summary, scope_included: current.scope_included, scope_excluded: current.scope_excluded,
    deliverables: current.deliverables, timeline: current.timeline, assumptions: current.assumptions,
    payment_terms: current.payment_terms, tax_label: current.tax_label, tax_rate: Number(current.tax_rate),
  };

  // Handover: existing client accounts only (admin).
  const { data: clientRows } = isAdmin && p.status === "accepted" && !archived
    ? await supabase.from("profiles").select("id, full_name, company_name, email, organization_id").eq("role", "client").is("archived_at", null).order("full_name").limit(2000)
    : { data: null };
  const clients = (clientRows ?? []).map((c) => ({
    id: c.id as string,
    name: [c.company_name, c.full_name, c.email].filter(Boolean).join(" · "),
    linked: c.organization_id === p.organization_id,
    otherOrg: Boolean(c.organization_id) && c.organization_id !== p.organization_id,
  })).sort((a, b) => Number(b.linked) - Number(a.linked));
  const { data: rel } = isAdmin && p.status === "accepted" && handoverRow
    ? await supabase.from("organization_businesses").select("relationship_status, account_owner_id, notes").eq("organization_id", p.organization_id).eq("business_code", p.business).maybeSingle()
    : { data: null };

  const pdfHref = (v: number) => `/api/proposals/${id}/pdf?version=${v}`;

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/proposals" className="ux-back">← Proposals and quotations</Link>
      <PageHeader
        eyebrow={`${docTypeLabel(p.doc_type)} · ${p.reference} · Rev ${p.current_version} · ${businessLabel(p.business)}`}
        title={p.title}
        description={
          <span className="ux-marks">
            <StatusMark tone={STATUS_TONE[p.status] ?? "neutral"}>{statusLabel(p.status)}</StatusMark>
            {archived ? <StatusMark tone="neutral">Archived</StatusMark> : null}
            {vs ? <span className={vs.tone === "ok" ? "ux-muted" : "ux-overdue"}>{vs.text}</span> : null}
            <span className="ux-muted">Owner: {p.owner_id ? who(p.owner_id) : "not assigned"}</span>
          </span>
        }
        actions={
          <>
            <a href={pdfHref(p.current_version)} className="ux-btn ux-btn--secondary">{frozen ? "Download PDF" : "Download draft PDF"}</a>
            {canEditDraft ? <SubmitButton id={id} /> : null}
            {isAdmin && live && editor && (p.status === "draft" || p.status === "in_review") ? (
              <ApproveButton id={id} selfApproval={selfApproval} total={formatAmount(preview.total, p.currency) || `${p.currency} 0`} />
            ) : null}
            {isAdmin && live && p.status === "in_review" ? <ReturnButton id={id} /> : null}
            {live && editor && p.status === "approved" ? <SentButton id={id} defaultTo={contact?.email ?? ""} /> : null}
            {live && editor && p.status === "sent" ? <ResponseButton id={id} version={p.current_version} expired={vs?.tone === "expired"} /> : null}
            {live && editor && (p.status === "approved" || p.status === "sent") ? <ReviseButton id={id} version={p.current_version} /> : null}
            {isAdmin && archived ? <RestoreButton id={id} /> : null}
          </>
        }
      />

      {archived ? <div className="ux-notice">Archived {formatMoment(p.archived_at)}: {p.archive_reason}. Nothing can change until an administrator restores it.</div> : null}
      {live && !editor ? <div className="ux-notice">You can read this proposal. Only the tender&apos;s owner, its team or an administrator can change it.</div> : null}
      {p.status === "in_review" && !isAdmin ? <div className="ux-notice">Awaiting an administrator&apos;s approval. The draft cannot be edited unless it is returned.</div> : null}
      {p.status === "approved" ? <div className="ux-notice">Version {p.current_version} is approved and frozen. Download the PDF, send it as usual, then record it as sent.</div> : null}
      {p.status === "accepted" ? (
        <div className="ux-notice">
          Accepted by {p.accepted_by_name}{p.accepted_by_title ? `, ${p.accepted_by_title}` : ""} on {formatMoment(p.accepted_at)} (version {p.accepted_version}).
          {" "}Nothing was created automatically. {isAdmin ? "Use the handover below when you are ready." : "An administrator hands it over to delivery."}
        </div>
      ) : null}
      {p.status === "declined" ? <div className="ux-notice">Declined: {declineLabel(p.declined_reason)}{p.declined_note ? `. ${p.declined_note}` : ""}</div> : null}
      {p.status === "withdrawn" ? <div className="ux-notice">Withdrawn: {withdrawLabel(p.withdrawn_reason)}{p.withdrawn_note ? `. ${p.withdrawn_note}` : ""}</div> : null}
      {/* Plan §10.4: the Phase 3 relationship prompt after a handover; nothing changes unless the administrator chooses. */}
      {isAdmin && handoverRow && org ? (
        <RelationshipPrompt orgId={org.id} orgName={org.name} business={p.business}
          current={rel?.relationship_status ?? null} accountOwnerId={rel?.account_owner_id ?? null} notes={rel?.notes ?? null} />
      ) : null}

      <Section title="For" aside={canEditDraft ? <DetailsEditor id={id} values={values} currencyLocked={currencyLocked}
        contacts={(contacts ?? []).filter((c) => !c.archived_at || c.id === p.contact_id).map((c) => ({ id: c.id, name: c.job_title ? `${c.full_name}, ${c.job_title}` : c.full_name }))} /> : undefined}>
        <dl className="ux-dl">
          <Row label="Organisation" value={org ? <><Link href={`/admin/organisations/${org.id}`}>{org.name}</Link>{org.district ? ` · ${org.district}` : ""}</> : null} />
          <Row label="Addressed to" value={contact ? <><Link href={`/admin/contacts/${contact.id}`}>{contact.full_name}</Link>{contact.job_title ? `, ${contact.job_title}` : ""}{contact.email ? <span className="ux-cell-sub">{contact.email}</span> : null}</> : null} />
          <Row label="Opportunity" value={opp ? <Link href={`/admin/pipeline/${opp.id}`}>{opp.reference} · {opp.title}</Link> : null} />
          <Row label="Tender" value={tender ? <Link href={`/admin/tenders/${tender.id}`}>{tender.reference} · {tender.title}</Link> : null} />
          <Row label="Business" value={businessLabel(p.business)} />
          <Row label="Currency" value={p.currency} />
          <Row label="Owner" value={p.owner_id ? who(p.owner_id) : null}
            action={!archived && (isAdmin || p.owner_id === user.id) ? <OwnerEditor id={id} ownerId={p.owner_id} people={people} /> : undefined} />
        </dl>
      </Section>

      <Section title={`Version ${p.current_version}${frozen ? " · approved, frozen" : p.status === "in_review" ? " · awaiting approval" : " · draft"}`}>
        <dl className="ux-dl">
          <Row label="Valid until" value={current.valid_until} />
          <Row label="Tax" value={Number(current.tax_rate) > 0 ? `${current.tax_label} (${Number(current.tax_rate)}%)` : "No tax line"} />
          <Row label="Payment terms" value={current.payment_terms ? <span style={{ whiteSpace: "pre-line" }}>{current.payment_terms}</span> : null} />
        </dl>
        {([["Summary", current.summary], ["What is included", current.scope_included], ["Deliverables", current.deliverables],
          ["Timeline", current.timeline], ["Not included", current.scope_excluded], ["Assumptions", current.assumptions]] as [string, string | null][])
          .filter(([, body]) => body).map(([h, body]) => (
            <div key={h} style={{ marginTop: 12 }}>
              <b style={{ fontSize: 13 }}>{h}</b>
              <p style={{ whiteSpace: "pre-line", margin: "4px 0 0" }}>{body}</p>
            </div>
          ))}
        {frozen ? (
          <p className="ux-muted" style={{ fontSize: 12, marginTop: 10 }}>
            Approved by {who(current.approved_by)} on {formatMoment(current.approved_at)}
            {current.approved_by_owner ? <> <StatusMark tone="warning">Self-approved</StatusMark></> : null}
            {current.approval_note ? ` · ${current.approval_note}` : ""}
          </p>
        ) : null}
      </Section>

      <Section title="Lines and totals" aside={canEditDraft ? <CopyPackageButton id={id} packages={(packages ?? []).filter((x) => x.currency === p.currency)} /> : undefined}>
        {canEditDraft ? (
          <LinesEditor id={id} lines={(lines ?? []) as LineRow[]} currency={p.currency} taxRate={Number(current.tax_rate)} taxLabel={current.tax_label} />
        ) : (lines ?? []).length === 0 ? <EmptyState title="No lines yet" /> : (
          <>
            <div className="ux-tablewrap">
              <table className="ux-table ux-table--stack" aria-label="Proposal lines">
                <thead><tr><th>Section</th><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead>
                <tbody>
                  {(lines ?? []).map((l, i) => (
                    <tr key={i}>
                      <td data-label="Section">{l.kind === "discount" ? "Discount" : l.section ?? ""}</td>
                      <td data-label="Description">{l.description}{l.detail ? <span className="ux-cell-sub">{l.detail}</span> : null}</td>
                      <td data-label="Qty">{Number(l.quantity)}{l.unit ? ` ${l.unit}` : ""}</td>
                      <td data-label="Unit price">{formatAmount(Number(l.unit_price), p.currency)}</td>
                      <td data-label="Amount">{formatAmount(Math.round(Number(l.quantity) * Number(l.unit_price) * 100) / 100, p.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="ux-dl" style={{ marginTop: 12 }}>
              <Row label="Subtotal" value={formatAmount(frozen ? Number(current.subtotal) : preview.subtotal, p.currency)} />
              {(frozen ? Number(current.discount_total) : preview.discount_total) ? <Row label="Discounts" value={`−${formatAmount(frozen ? Number(current.discount_total) : preview.discount_total, p.currency)}`} /> : null}
              {Number(current.tax_rate) > 0 ? <Row label={current.tax_label ?? "Tax"} value={formatAmount(frozen ? Number(current.tax_amount) : preview.tax_amount, p.currency)} /> : null}
              <Row label="Total" value={<b>{formatAmount(shownTotal, p.currency)}</b>} />
            </dl>
            <p className="ux-muted" style={{ fontSize: 12 }}>{frozen ? "Totals calculated by the database and frozen at approval." : "A preview; the database calculates and freezes totals at approval."}</p>
          </>
        )}
      </Section>

      <Section title="Versions">
        <div>
          {(versions ?? []).map((v) => (
            <div key={v.id} className="ux-row ux-row--plain">
              <span className="ux-row-main">
                Version {v.version}{v.version === p.accepted_version ? " · accepted" : ""}
                <small>
                  {v.approved_at ? `Approved ${formatMoment(v.approved_at)}${v.approved_by_owner ? " (self-approved)" : ""} · ${formatAmount(Number(v.total), p.currency)}` : "Not approved"}
                  {v.sent_at ? ` · Sent ${formatMoment(v.sent_at)} by ${channelLabel(v.sent_channel)}${v.sent_to ? ` to ${v.sent_to}` : ""}` : ""}
                </small>
              </span>
              <span className="ux-row-end"><a href={pdfHref(v.version)}>{v.approved_at ? "PDF" : "Draft PDF"}</a></span>
            </div>
          ))}
        </div>
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>Approved versions never change. Every download is recorded.</p>
      </Section>

      {p.status === "accepted" || handoverRow || (projects ?? []).length ? (
        <Section title="Delivery" aside={isAdmin && p.status === "accepted" && !archived && org ? (
          <HandoverButton id={id} organisation={org.name} clients={clients} title={p.title}
            existing={{ project: createdKinds.has("project"), agreement: createdKinds.has("agreement"), invoice: createdKinds.has("invoice") }} />
        ) : undefined}>
          <dl className="ux-dl">
            <Row label="Signed acceptance" value={p.signed_copy_path ? <>{p.signed_copy_name} <SignedCopyDownload id={id} label="Download" /></> : null}
              action={!p.signed_copy_path && p.status === "accepted" && editor && !archived ? <SignedCopyUpload id={id} /> : undefined} />
            <Row label="Projects" value={(projects ?? []).length ? (projects ?? []).map((x) => <span key={x.id} style={{ display: "block" }}><Link href={`/admin/projects/${x.id}`}>{x.title}</Link> · {x.status}</span>) : null} />
            <Row label="Agreement" value={createdKinds.has("agreement") ? (isAdmin
              ? <Link href={`/admin/agreements/${(handoverRows(history ?? []).find((h) => h.kind === "agreement")?.id) ?? ""}`}>Draft agreement</Link>
              : "Draft agreement created") : null} />
            <Row label="Invoice" value={createdKinds.has("invoice") ? (isAdmin
              ? <Link href={`/admin/invoices/${(handoverRows(history ?? []).find((h) => h.kind === "invoice")?.id) ?? ""}`}>Draft invoice</Link>
              : "Draft invoice created") : null} />
          </dl>
          <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>
            The handover creates drafts only, for an existing client account. It never creates an account, sends an invoice, takes a payment or activates an agreement.
          </p>
          {isAdmin && p.status === "accepted" && !handoverRow && !archived ? <p style={{ marginTop: 8 }}><RevokeButton id={id} /></p> : null}
        </Section>
      ) : null}

      <Section title="History" aside={!archived ? (
        <span style={{ display: "inline-flex", gap: 10 }}>
          {live && editor ? <WithdrawButton id={id} /> : null}
          {isAdmin && p.status !== "accepted" ? <ArchiveButton id={id} /> : null}
        </span>
      ) : undefined}>
        {(history ?? []).length === 0 ? <EmptyState title="No history yet" /> : (
          <div>
            {(history ?? []).map((h) => (
              <div key={h.id} className="ux-row ux-row--plain">
                <span className="ux-row-main">
                  {historyText(h, who, p.currency)}
                  <small>{who(h.actor_id)}{h.version ? ` · version ${h.version}` : ""}{h.note ? ` · ${h.note}` : ""}</small>
                </span>
                <span className="ux-row-end ux-muted">{formatMoment(h.created_at)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>History cannot be edited or deleted. Created {formatMoment(p.created_at)} by {who(p.created_by)}.</p>
      </Section>
    </div>
  );
}

const handoverRows = (history: { event: string; new_value: unknown }[]) =>
  history.filter((h) => h.event === "delivery_record_created").map((h) => (h.new_value ?? {}) as { kind?: string; id?: string });

type H = { event: string; from_status: string | null; to_status: string | null; old_value: unknown; new_value: unknown };

function historyText(h: H, who: (id: string | null) => string, currency: string): ReactNode {
  const nv = (h.new_value ?? {}) as Record<string, unknown>;
  const ov = (h.old_value ?? {}) as Record<string, unknown>;
  const label = HISTORY_LABELS[h.event] ?? h.event;
  switch (h.event) {
    case "approved":
      return <>{label}{typeof nv.total === "number" || typeof nv.total === "string" ? `: ${formatAmount(Number(nv.total), currency)}` : ""}
        {nv.self_approved ? <> <StatusMark tone="warning">Self-approved</StatusMark></> : null}</>;
    case "sent":
      return `${label}${nv.channel ? ` by ${channelLabel(String(nv.channel))}` : ""}`;
    case "declined":
      return `${label}${nv.reason ? `: ${declineLabel(String(nv.reason))}` : ""}`;
    case "withdrawn":
      return `${label}${nv.reason ? `: ${withdrawLabel(String(nv.reason))}` : ""}`;
    case "owner_changed":
      return `${label}: ${who((ov.owner_id as string | null) ?? null)} → ${who((nv.owner_id as string | null) ?? null)}`;
    case "delivery_record_created":
      return `${label}: draft ${String(nv.kind ?? "record")}`;
    case "submitted": case "returned": case "accepted": case "acceptance_revoked":
      return `${label}${h.from_status && h.to_status ? ` (${statusLabel(h.from_status)} → ${statusLabel(h.to_status)})` : ""}`;
    case "edited":
      return `${label}: ${Object.keys(nv).join(", ").replace(/_/g, " ")}`;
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
