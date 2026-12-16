"use client";

// Dialogs and buttons for tenders. Every one calls a server action in lib/actions/tenders.ts,
// which checks the role and editing rights again before the database function does.
import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { createClient as createBrowserSupabase } from "@/lib/supabase/client";
import { BUSINESS_UNITS } from "@/lib/business-units";
import {
  addTenderLink, approveTender, archiveTender, archiveTenderDocument, assignTenderOwner, attachLibraryDocument, createTender,
  decideTender, documentDownloadUrl, markSubmittedCopy, moveTender, planTenderFollowUps, prepareTenderUpload, rateTender,
  recommendTender, recordOutcome, recordSubmission, registerTenderUpload, reopenTender, restoreTender, saveRequirement,
  setTenderBusinesses, setTenderTeam, updateTender, type TenderActionResult,
} from "@/lib/actions/tenders";
import {
  ACCEPT_ATTR, ADMIN_MOVES, BACK_MOVES, BUCKET, CLOSING_WITH_NOTE, CRITERIA, CRITERION_LABELS, CURRENCIES, DEDICATED_MOVES,
  DOCUMENT_CATEGORIES, MOVES, NO_BID_REASONS, LOSS_REASONS, RATING_LABELS, RECOMMENDATIONS,
  REQUIREMENT_CATEGORIES, REQUIREMENT_STATUSES, SOURCES, SUBMISSION_METHODS, TEAM_ROLES, TENDER_TYPES, VALUE_BASES, WIN_FACTORS,
  isKnockout, ratingsFor, reasonsFor, statusLabel,
} from "@/lib/tenders/vocab";
import { isoToKampalaLocal, type FollowUpSuggestion } from "@/lib/tenders/dates";

type Person = { id: string; name: string };

function useAction() {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  function run(fn: () => Promise<TenderActionResult>, ok: string, after?: (r: TenderActionResult) => void) {
    setError("");
    start(async () => {
      const r = await fn();
      after?.(r);
      if (r.error) {
        setError(r.error);
        return;
      }
      toast(ok);
      router.refresh();
    });
  }
  return { busy, error, setError, run };
}

const formValues = (form: HTMLFormElement, multi: string[] = []) => {
  const raw: Record<string, unknown> = {};
  const fd = new FormData(form);
  for (const k of new Set(fd.keys())) {
    const all = fd.getAll(k).filter((v): v is string => typeof v === "string");
    raw[k] = multi.includes(k) ? all : all[0];
  }
  return raw;
};

function EditDialog({
  title, intro, trigger = "Edit", triggerClass = "ux-textbtn", children, onSubmit, busy, error, open, setOpen, submitLabel = "Save",
  disabled, wide,
}: {
  title: string; intro?: ReactNode; trigger?: ReactNode; triggerClass?: string; children: ReactNode;
  onSubmit: (form: HTMLFormElement) => void; busy: boolean; error: string; open: boolean; setOpen: (v: boolean) => void;
  submitLabel?: string; disabled?: boolean; wide?: boolean;
}) {
  const id = `dlg-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{trigger}</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy={id} maxWidth={wide ? 860 : 640}>
          <>
            <h3 id={id}>{title}</h3>
            {intro ? <div className="ux-desc">{intro}</div> : null}
            <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); onSubmit(e.currentTarget); }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <div className="ux-formgrid">{children}</div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className="ux-btn ux-btn--primary" disabled={busy || disabled}>{busy ? "Saving…" : submitLabel}</button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </>
  );
}

function Field({ label, children, full, hint }: { label: string; children: ReactNode; full?: boolean; hint?: string }) {
  return (
    <label className={`ux-field${full ? " ux-full" : ""}`}>
      <span>{label}</span>
      {children}
      {hint ? <small className="ux-muted">{hint}</small> : null}
    </label>
  );
}

const Options = ({ list, empty }: { list: readonly { value: string; label: string }[]; empty?: string }) => (
  <>
    {empty !== undefined ? <option value="">{empty}</option> : null}
    {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
  </>
);

// ── Add tender (quick capture, §4.1.2) ────────────────────────────────────────────────────────

export function AddTenderButton({ organisations, people, currentUserId, preset }: {
  organisations: { id: string; name: string }[]; people: Person[]; currentUserId: string;
  preset?: { organization_id?: string; contact_id?: string; origin_lead_id?: string; related_opportunity_id?: string };
}) {
  const [open, setOpen] = useState(false);
  const [dups, setDups] = useState<TenderActionResult["duplicates"]>(undefined);
  const { busy, error, setError, run } = useAction();
  const router = useRouter();
  const submit = (form: HTMLFormElement) => {
    const raw = formValues(form);
    if (preset?.organization_id) raw.organization_id = preset.organization_id;
    for (const k of ["contact_id", "origin_lead_id", "related_opportunity_id"] as const) if (preset?.[k]) raw[k] = preset[k];
    const confirm = Boolean(dups?.length);
    run(() => createTender(raw, confirm), "Tender recorded.", (r) => {
      if (r.duplicates?.length) { setDups(r.duplicates); return; }
      if (r.id) { setOpen(false); setDups(undefined); router.push(`/admin/tenders/${r.id}`); }
    });
  };
  return (
    <EditDialog title="Add a tender" trigger="Add tender" triggerClass="ux-btn ux-btn--primary" open={open}
      setOpen={(v) => { setOpen(v); if (!v) { setDups(undefined); setError(""); } }} onSubmit={submit} busy={busy} error={error}
      submitLabel={dups?.length ? "Save anyway" : "Add tender"}
      intro="Record the notice as you received it. Only the type, title, issuer, source and lead business are needed now; the rest can follow. The issuer does not need to be a client of the business.">
      {dups?.length ? (
        <div className="ux-notice ux-full" role="status">
          <b>Possible duplicates from this issuer:</b>
          <ul style={{ margin: "6px 0 0 18px" }}>
            {dups.map((d) => (
              <li key={d.id}><Link href={`/admin/tenders/${d.id}`} target="_blank">{d.reference} · {d.title}</Link>{" "}
                <span className="ux-muted">({statusLabel(d.status)}; {d.reasons.map((x) => x.replaceAll("_", " ")).join(", ")})</span></li>
            ))}
          </ul>
          <p style={{ margin: "6px 0 0" }}>If this is a different tender, press Save anyway.</p>
        </div>
      ) : null}
      <Field label="Type"><select name="tender_type" className="ux-input ux-select" required defaultValue="rfq"><Options list={TENDER_TYPES} /></select></Field>
      <Field label="Source"><select name="source" className="ux-input ux-select" required defaultValue=""><Options list={SOURCES} empty="Where did it come from?" /></select></Field>
      <Field label="Title" full><input name="title" className="ux-input" required minLength={3} maxLength={200} placeholder="e.g. Photography for the annual conference" /></Field>
      {preset?.organization_id ? null : (
        <Field label="Issuing organisation" full hint="Not listed? Add the organisation first under Organisations.">
          <select name="organization_id" className="ux-input ux-select" required defaultValue="">
            <option value="">Choose the issuer</option>
            {organisations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Lead business">
        <select name="lead_business" className="ux-input ux-select" required defaultValue="">
          <option value="">Choose</option>
          {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
        </select>
      </Field>
      <Field label="Issuer's reference"><input name="issuer_reference" className="ux-input" maxLength={120} /></Field>
      <Field label="Submission deadline (Kampala time)"><input type="datetime-local" name="submission_deadline_at" className="ux-input" /></Field>
      <Field label="Owner">
        <select name="owner_id" className="ux-input ux-select" defaultValue={currentUserId}>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === currentUserId ? " (me)" : ""}</option>)}
        </select>
      </Field>
      <Field label="Link to the notice" full hint="Shown as a link only; it is never fetched."><input name="source_url" type="url" className="ux-input" placeholder="https://" maxLength={500} /></Field>
    </EditDialog>
  );
}

// ── Details ─────────────────────────────────────────────────────────────────────────────────────

export type TenderValues = Record<string, string | number | boolean | null>;
type Section = "summary" | "dates" | "values";

export function DetailsEditor({ id, section, t, contacts, leads, opportunities, locked }: {
  id: string; section: Section; t: TenderValues;
  contacts?: { id: string; label: string }[]; leads?: { id: string; label: string }[]; opportunities?: { id: string; label: string }[];
  /** Bid value and type are fixed once approved. */
  locked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const s = (k: string) => (t[k] === null || t[k] === undefined ? "" : String(t[k]));
  const moment = (k: string) => isoToKampalaLocal(t[k] as string | null);
  const submit = (form: HTMLFormElement) => {
    const raw = formValues(form);
    if (section === "dates") raw.site_visit_mandatory = form.querySelector<HTMLInputElement>("[name=site_visit_mandatory]")?.checked ?? false;
    run(() => updateTender(id, raw), "Saved.", (r) => { if (!r.error) setOpen(false); });
  };
  const titles: Record<Section, string> = { summary: "Edit details", dates: "Edit key dates", values: "Edit values" };
  return (
    <EditDialog title={titles[section]} open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error} wide
      intro={section === "dates" ? "Times are Kampala time." : section === "values" ? "Each amount has its own currency. UGX and USD are never converted." : undefined}>
      {section === "summary" ? (
        <>
          {locked ? null : <Field label="Type"><select name="tender_type" className="ux-input ux-select" defaultValue={s("tender_type")}><Options list={TENDER_TYPES} /></select></Field>}
          <Field label="Source"><select name="source" className="ux-input ux-select" defaultValue={s("source")}><Options list={SOURCES} /></select></Field>
          <Field label="Title" full><input name="title" className="ux-input" defaultValue={s("title")} required minLength={3} maxLength={200} /></Field>
          <Field label="Issuer's reference"><input name="issuer_reference" className="ux-input" defaultValue={s("issuer_reference")} maxLength={120} /></Field>
          <Field label="Contact at the issuer">
            <select name="contact_id" className="ux-input ux-select" defaultValue={s("contact_id")}>
              <option value="">None</option>
              {(contacts ?? []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </Field>
          <Field label="Source details"><input name="source_detail" className="ux-input" defaultValue={s("source_detail")} maxLength={300} /></Field>
          <Field label="Link to the notice" hint="Shown as a link only; never fetched."><input name="source_url" type="url" className="ux-input" defaultValue={s("source_url")} maxLength={500} /></Field>
          <Field label="District"><input name="district" className="ux-input" defaultValue={s("district")} maxLength={80} /></Field>
          <Field label="Location"><input name="location" className="ux-input" defaultValue={s("location")} maxLength={300} /></Field>
          <Field label="Related lead">
            <select name="origin_lead_id" className="ux-input ux-select" defaultValue={s("origin_lead_id")}>
              <option value="">None</option>
              {(leads ?? []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </Field>
          <Field label="Related opportunity">
            <select name="related_opportunity_id" className="ux-input ux-select" defaultValue={s("related_opportunity_id")}>
              <option value="">None</option>
              {(opportunities ?? []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </Field>
          <Field label="Scope and description" full><textarea name="description" className="ux-input" rows={5} defaultValue={s("description")} maxLength={8000} /></Field>
        </>
      ) : section === "dates" ? (
        <>
          <Field label="Published"><input type="date" name="published_on" className="ux-input" defaultValue={s("published_on")} /></Field>
          <Field label="Clarification deadline"><input type="datetime-local" name="clarification_deadline_at" className="ux-input" defaultValue={moment("clarification_deadline_at")} /></Field>
          <Field label="Site visit"><input type="datetime-local" name="site_visit_at" className="ux-input" defaultValue={moment("site_visit_at")} /></Field>
          <label className="ux-field" style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <input type="checkbox" name="site_visit_mandatory" defaultChecked={Boolean(t.site_visit_mandatory)} /> <span>Site visit is mandatory</span>
          </label>
          <Field label="Internal review by"><input type="date" name="internal_review_due_on" className="ux-input" defaultValue={s("internal_review_due_on")} /></Field>
          <Field label="Submission deadline"><input type="datetime-local" name="submission_deadline_at" className="ux-input" defaultValue={moment("submission_deadline_at")} /></Field>
          <Field label="How bids are submitted"><select name="submission_method" className="ux-input ux-select" defaultValue={s("submission_method")}><Options list={SUBMISSION_METHODS} empty="Not known" /></select></Field>
          <Field label="Submission address or portal" full><input name="submission_address" className="ux-input" defaultValue={s("submission_address")} maxLength={500} /></Field>
          <Field label="Bid opening"><input type="datetime-local" name="opening_at" className="ux-input" defaultValue={moment("opening_at")} /></Field>
          <Field label="Bid validity (days)"><input type="number" min={1} max={365} name="bid_validity_days" className="ux-input" defaultValue={s("bid_validity_days")} /></Field>
          <Field label="Expected decision"><input type="date" name="expected_decision_on" className="ux-input" defaultValue={s("expected_decision_on")} /></Field>
        </>
      ) : (
        <>
          <Field label="Estimated value"><input name="estimated_value" inputMode="decimal" className="ux-input" defaultValue={s("estimated_value")} /></Field>
          <Field label="Currency"><select name="estimated_currency" className="ux-input ux-select" defaultValue={s("estimated_currency")}><option value="">None</option>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Based on"><select name="value_basis" className="ux-input ux-select" defaultValue={s("value_basis")}><Options list={VALUE_BASES} /></select></Field>
          <span />
          {locked ? (
            <p className="ux-muted ux-full" style={{ margin: 0 }}>The bid value is fixed once the submission is approved. Move the tender back to preparing to change it.</p>
          ) : (
            <>
              <Field label="Our bid value"><input name="bid_value" inputMode="decimal" className="ux-input" defaultValue={s("bid_value")} /></Field>
              <Field label="Bid currency"><select name="bid_currency" className="ux-input ux-select" defaultValue={s("bid_currency")}><option value="">None</option>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            </>
          )}
          <Field label="Expected cost" hint="In the bid currency."><input name="expected_cost" inputMode="decimal" className="ux-input" defaultValue={s("expected_cost")} /></Field>
          <Field label="Cost currency"><select name="cost_currency" className="ux-input ux-select" defaultValue={s("cost_currency")}><option value="">None</option>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        </>
      )}
    </EditDialog>
  );
}

// ── Businesses, team and owner ─────────────────────────────────────────────────────────────────

export function BusinessesEditor({ id, current }: { id: string; current: { business: string; is_lead: boolean; services: string | null }[] }) {
  const [open, setOpen] = useState(false);
  const [lead, setLead] = useState(current.find((b) => b.is_lead)?.business ?? "");
  const { busy, error, run } = useAction();
  const submit = (form: HTMLFormElement) => {
    const list = BUSINESS_UNITS.filter((b) => (form.querySelector<HTMLInputElement>(`[name=biz_${b.code}]`)?.checked))
      .map((b) => ({ business: b.code, is_lead: b.code === lead, services: (form.querySelector<HTMLInputElement>(`[name=svc_${b.code}]`)?.value ?? "").trim() || null }));
    run(() => setTenderBusinesses(id, list), "Businesses saved.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <EditDialog title="Businesses taking part" open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error}
      intro="One to four businesses, one of them the lead. A business can take part without any relationship with the issuer; nothing about the relationship is changed.">
      {BUSINESS_UNITS.map((b) => {
        const cur = current.find((x) => x.business === b.code);
        return (
          <div key={b.code} className="ux-full" style={{ display: "grid", gridTemplateColumns: "1fr 90px 2fr", gap: 8, alignItems: "center" }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name={`biz_${b.code}`} defaultChecked={Boolean(cur)} />{b.shortName}</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="radio" name="lead" checked={lead === b.code} onChange={() => setLead(b.code)} />Lead</label>
            <input name={`svc_${b.code}`} className="ux-input" placeholder="Services offered (optional)" defaultValue={cur?.services ?? ""} maxLength={300} />
          </div>
        );
      })}
    </EditDialog>
  );
}

export function TeamEditor({ id, ownerId, team, people }: { id: string; ownerId: string | null; team: { profile_id: string; team_role: string }[]; people: Person[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const submit = (form: HTMLFormElement) => {
    const members = people.filter((p) => p.id !== ownerId && form.querySelector<HTMLInputElement>(`[name=m_${p.id}]`)?.checked)
      .map((p) => ({ profile_id: p.id, team_role: form.querySelector<HTMLSelectElement>(`[name=r_${p.id}]`)?.value ?? "other" }));
    run(() => setTenderTeam(id, members), "Team saved.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <EditDialog title="Tender team" open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error}
      intro="Team members can edit the tender, its checklist and documents. The decision and approval stay with an administrator.">
      {people.filter((p) => p.id !== ownerId).map((p) => {
        const cur = team.find((m) => m.profile_id === p.id);
        return (
          <div key={p.id} className="ux-full" style={{ display: "grid", gridTemplateColumns: "1fr 180px", gap: 8, alignItems: "center" }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name={`m_${p.id}`} defaultChecked={Boolean(cur)} />{p.name}</label>
            <select name={`r_${p.id}`} className="ux-input ux-select" defaultValue={cur?.team_role ?? "technical"}><Options list={TEAM_ROLES} /></select>
          </div>
        );
      })}
    </EditDialog>
  );
}

export function OwnerEditor({ id, ownerId, people }: { id: string; ownerId: string | null; people: Person[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Change owner" trigger="Change" open={open} setOpen={setOpen} busy={busy} error={error}
      onSubmit={(f) => { const v = formValues(f); run(() => assignTenderOwner(id, String(v.owner_id ?? ""), String(v.note ?? "")), "Owner changed.", (r) => { if (!r.error) setOpen(false); }); }}>
      <Field label="New owner"><select name="owner_id" className="ux-input ux-select" defaultValue={ownerId ?? ""} required>
        {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Note" full><input name="note" className="ux-input" maxLength={2000} /></Field>
    </EditDialog>
  );
}

// ── Moves ─────────────────────────────────────────────────────────────────────────────────────

export function MoveButton({ id, reference, status, isAdmin }: { id: string; reference: string; status: string; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const { busy, error, setError, run } = useAction();
  const moves = (MOVES[status] ?? []).filter((m) => !DEDICATED_MOVES[`${status}>${m}`] && (isAdmin || !ADMIN_MOVES.has(`${status}>${m}`)));
  if (!moves.length) return null;
  const reasons = to === "dismissed" || to === "withdrawn" ? reasonsFor(to) : [];
  const noteNeeded = BACK_MOVES.has(`${status}>${to}`) || CLOSING_WITH_NOTE.has(to);
  return (
    <EditDialog title={`Move ${reference}`} trigger="Move" triggerClass="ux-btn ux-btn--secondary ux-btn--sm" open={open}
      setOpen={(v) => { setOpen(v); if (!v) { setTo(""); setError(""); } }} busy={busy} error={error} disabled={!to}
      submitLabel={to ? `Move to ${statusLabel(to)}` : "Move"}
      intro={<>Now <b>{statusLabel(status)}</b>. Only the permitted next steps are listed; the database checks the rules again.</>}
      onSubmit={(f) => run(() => moveTender(id, to, formValues(f)), `Moved to ${statusLabel(to)}.`, (r) => { if (!r.error) { setOpen(false); setTo(""); } })}>
      <Field label="Move to" full>
        <select className="ux-input ux-select" value={to} onChange={(e) => setTo(e.target.value)} required>
          <option value="">Choose</option>
          {moves.map((m) => <option key={m} value={m}>{statusLabel(m)}</option>)}
        </select>
      </Field>
      {reasons.length ? <Field label="Main reason" full><select name="reason" className="ux-input ux-select" required defaultValue=""><Options list={reasons} empty="Choose" /></select></Field> : null}
      {to ? <Field label={noteNeeded ? "Note (required)" : "Note"} full><textarea name="note" className="ux-input" rows={3} maxLength={2000} required={noteNeeded} minLength={noteNeeded ? 5 : undefined} /></Field> : null}
    </EditDialog>
  );
}

// ── Assessment, recommendation and decision ────────────────────────────────────────────────────

export function AssessmentEditor({ id, items }: { id: string; items: { criterion: string; rating: string; note: string | null }[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const submit = (form: HTMLFormElement) => {
    const raw: Record<string, { rating: string; note: string }> = {};
    for (const c of CRITERIA) {
      const rating = form.querySelector<HTMLSelectElement>(`[name=rt_${c}]`)?.value ?? "";
      if (!rating) continue;
      raw[c] = { rating, note: form.querySelector<HTMLInputElement>(`[name=nt_${c}]`)?.value ?? "" };
    }
    run(() => rateTender(id, raw), "Assessment saved.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <EditDialog title="Bid / no-bid assessment" trigger="Rate criteria" triggerClass="ux-textbtn ux-textbtn--strong" open={open} setOpen={setOpen}
      onSubmit={submit} busy={busy} error={error} wide
      intro="The first four are knockouts (pass or fail). A criterion rated unknown needs a note before the decision. The band is a guide; an administrator decides.">
      {CRITERIA.map((c) => {
        const cur = items.find((i) => i.criterion === c);
        return (
          <div key={c} className="ux-full" style={{ display: "grid", gridTemplateColumns: "1.2fr 130px 2fr", gap: 8, alignItems: "center" }}>
            <span>{CRITERION_LABELS[c]}{isKnockout(c) ? <small className="ux-muted"> · knockout</small> : null}</span>
            <select name={`rt_${c}`} className="ux-input ux-select" defaultValue={cur?.rating ?? ""}>
              <option value="">Not rated</option>
              {ratingsFor(c).map((r) => <option key={r} value={r}>{RATING_LABELS[r]}</option>)}
            </select>
            <input name={`nt_${c}`} className="ux-input" placeholder="Note" defaultValue={cur?.note ?? ""} maxLength={1000} />
          </div>
        );
      })}
    </EditDialog>
  );
}

export function RecommendButton({ id, band }: { id: string; band: string | null }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Recommend" trigger="Recommend" triggerClass="ux-textbtn ux-textbtn--strong" open={open} setOpen={setOpen} busy={busy} error={error}
      intro={band === "blocked" ? "A knockout criterion fails. Recommending a bid needs a note of at least 20 characters explaining why." : "Your recommendation goes to an administrator, who decides."}
      onSubmit={(f) => { const v = formValues(f); run(() => recommendTender(id, v.recommendation, v.note), "Recommendation saved.", (r) => { if (!r.error) setOpen(false); }); }}>
      <Field label="Recommendation" full><select name="recommendation" className="ux-input ux-select" required defaultValue=""><Options list={RECOMMENDATIONS} empty="Choose" /></select></Field>
      <Field label="Why" full><textarea name="note" className="ux-input" rows={3} required minLength={5} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function DecideButton({ id, selfDecision }: { id: string; selfDecision: boolean }) {
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState("");
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Bid decision" trigger="Decide" triggerClass="ux-btn ux-btn--primary ux-btn--sm" open={open} setOpen={setOpen} busy={busy} error={error}
      disabled={!decision} submitLabel={decision === "no_bid" ? "Record no bid" : "Decide to bid"}
      intro={selfDecision ? <>You own this tender. Your decision is allowed and will be recorded and shown as <b>self-decided</b>.</> : "Your decision, time and note are recorded."}
      onSubmit={(f) => { const v = formValues(f); run(() => decideTender(id, decision, v.reason, v.note), "Decision recorded.", (r) => { if (!r.error) setOpen(false); }); }}>
      <Field label="Decision" full>
        <select className="ux-input ux-select" value={decision} onChange={(e) => setDecision(e.target.value)} required>
          <option value="">Choose</option><option value="bid">Bid</option><option value="no_bid">Do not bid</option>
        </select>
      </Field>
      {decision === "no_bid" ? <Field label="Main reason" full><select name="reason" className="ux-input ux-select" required defaultValue=""><Options list={NO_BID_REASONS} empty="Choose" /></select></Field> : null}
      <Field label="Note" full><textarea name="note" className="ux-input" rows={3} required minLength={5} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ApproveButton({ id, selfApproval, needsBid }: { id: string; selfApproval: boolean; needsBid: boolean }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Approve the submission" trigger="Approve" triggerClass="ux-btn ux-btn--primary ux-btn--sm" open={open} setOpen={setOpen} busy={busy} error={error}
      submitLabel="Approve for submission"
      intro={<>{selfApproval ? <>You own this tender. Approving is allowed and will be recorded and shown as <b>self-approved</b>. </> : null}
        Once approved, the bid value and type are fixed.{needsBid ? " A bid value is required." : ""}</>}
      onSubmit={(f) => { const v = formValues(f); run(() => approveTender(id, v.note), "Submission approved.", (r) => { if (!r.error) setOpen(false); }); }}>
      <Field label="Note" full><textarea name="note" className="ux-input" rows={3} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function SubmitButton({ id, method }: { id: string; method: string | null }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Record the submission" trigger="Record submission" triggerClass="ux-btn ux-btn--primary ux-btn--sm" open={open} setOpen={setOpen}
      busy={busy} error={error} submitLabel="Record submission"
      intro="Record what was sent. Documents marked as submitted copies are frozen from now on. If it was after the deadline, explain why in the note."
      onSubmit={(f) => run(() => recordSubmission(id, formValues(f)), "Submission recorded.", (r) => { if (!r.error) setOpen(false); })}>
      <Field label="Submitted at (Kampala time)" hint="Leave empty for now."><input type="datetime-local" name="submitted_at" className="ux-input" /></Field>
      <Field label="Method"><select name="submission_method" className="ux-input ux-select" defaultValue={method ?? ""} required><Options list={SUBMISSION_METHODS} empty="Choose" /></select></Field>
      <Field label="Confirmation" full hint="Receipt number or email subject, or add a submission receipt document first."><input name="submission_confirmation" className="ux-input" maxLength={500} /></Field>
      <Field label="Note" full><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function OutcomeButton({ id, tenderType, hasBid, bidCurrency, today }: { id: string; tenderType: string; hasBid: boolean; bidCurrency: string | null; today: string }) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState("");
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Record the outcome" trigger="Record outcome" triggerClass="ux-btn ux-btn--primary ux-btn--sm" open={open} setOpen={setOpen}
      busy={busy} error={error} disabled={!outcome} submitLabel="Record outcome"
      intro="Recording a win creates nothing else: no client account, project, invoice or agreement."
      onSubmit={(f) => run(() => recordOutcome(id, { ...formValues(f, ["win_factors"]), outcome }), "Outcome recorded.", (r) => { if (!r.error) setOpen(false); })}>
      <Field label="Outcome"><select className="ux-input ux-select" value={outcome} onChange={(e) => setOutcome(e.target.value)} required>
        <option value="">Choose</option><option value="awarded">{tenderType === "supplier_registration" ? "Registered / awarded" : "Awarded"}</option><option value="not_awarded">Not awarded</option></select></Field>
      <Field label="Date of the outcome"><input type="date" name="outcome_on" className="ux-input" max={today} defaultValue={today} required /></Field>
      {outcome === "awarded" ? (
        <>
          <fieldset className="ux-field ux-full" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontSize: 13, marginBottom: 4 }}>Why we won</legend>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              {WIN_FACTORS.map((w) => <label key={w.value} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13.5 }}><input type="checkbox" name="win_factors" value={w.value} />{w.label}</label>)}
            </div>
          </fieldset>
          <Field label={`Awarded value${hasBid ? " (required)" : ""}`}><input name="awarded_value" inputMode="decimal" className="ux-input" required={hasBid} /></Field>
          <Field label="Currency"><select name="awarded_currency" className="ux-input ux-select" defaultValue={bidCurrency ?? ""}><option value="">None</option>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          {tenderType === "supplier_registration" ? <Field label="Registered until"><input type="date" name="registration_valid_until" className="ux-input" required /></Field> : null}
        </>
      ) : outcome === "not_awarded" ? (
        <Field label="Main reason" full><select name="reason" className="ux-input ux-select" required defaultValue=""><Options list={LOSS_REASONS} empty="Choose" /></select></Field>
      ) : null}
      <Field label="Note" full><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></Field>
    </EditDialog>
  );
}

function ReasonDialog({ title, trigger, triggerClass, intro, min, action, ok, submitLabel }: {
  title: string; trigger: string; triggerClass?: string; intro: ReactNode; min: number; ok: string; submitLabel: string;
  action: (reason: string) => Promise<TenderActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title={title} trigger={trigger} triggerClass={triggerClass ?? "ux-btn ux-btn--secondary ux-btn--sm"} open={open} setOpen={setOpen}
      busy={busy} error={error} intro={intro} submitLabel={submitLabel}
      onSubmit={(f) => run(() => action(String(formValues(f).reason ?? "")), ok, (r) => { if (!r.error) setOpen(false); })}>
      <Field label="Reason" full><textarea name="reason" className="ux-input" rows={3} required minLength={min} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ReopenButton({ id }: { id: string }) {
  return <ReasonDialog title="Reopen tender" trigger="Reopen" min={10} ok="Reopened." submitLabel="Reopen"
    intro="The tender returns to the status it had before it closed. The earlier result stays in the history." action={(r) => reopenTender(id, r)} />;
}
export function ArchiveButton({ id }: { id: string }) {
  return <ReasonDialog title="Archive tender" trigger="Archive" triggerClass="ux-textbtn" min={10} ok="Archived." submitLabel="Archive"
    intro="For a record created by mistake or a duplicate. Nothing is deleted; it can be restored." action={(r) => archiveTender(id, r)} />;
}
export function RestoreButton({ id }: { id: string }) {
  return <ReasonDialog title="Restore tender" trigger="Restore" min={10} ok="Restored." submitLabel="Restore"
    intro="The tender becomes visible and editable again." action={(r) => restoreTender(id, r)} />;
}

// ── Requirements ──────────────────────────────────────────────────────────────────────────────

export type RequirementLite = {
  id: string; category: string; description: string; mandatory: boolean; status: string; status_note: string | null;
  assignee_id: string | null; due_on: string | null;
};

export function RequirementEditor({ tenderId, req, people, isAdmin }: { tenderId: string; req?: RequirementLite; people: Person[]; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(req?.status ?? "pending");
  const { busy, error, run } = useAction();
  const mandatoryLocked = Boolean(req?.mandatory) && !isAdmin;
  const statuses = REQUIREMENT_STATUSES.filter((s) => s.value !== "waived" || isAdmin || !req?.mandatory);
  const submit = (form: HTMLFormElement) => {
    const raw = formValues(form);
    raw.mandatory = form.querySelector<HTMLInputElement>("[name=mandatory]")?.checked ?? false;
    if (mandatoryLocked) delete raw.mandatory;
    run(() => saveRequirement(req?.id ?? null, tenderId, raw), req ? "Requirement saved." : "Requirement added.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <EditDialog title={req ? "Edit requirement" : "Add requirement"} trigger={req ? "Edit" : "+ Add requirement"}
      triggerClass={req ? "ux-textbtn" : "ux-textbtn ux-textbtn--strong"} open={open} setOpen={setOpen} busy={busy} error={error} onSubmit={submit}
      intro={req?.mandatory && !isAdmin ? "Only an administrator can waive a mandatory item, make it optional or remove it." : "Bid securities and bonds are recorded under 'Security or bond'."}>
      <Field label="Kind"><select name="category" className="ux-input ux-select" defaultValue={req?.category ?? ""} required><Options list={REQUIREMENT_CATEGORIES} empty="Choose" /></select></Field>
      <label className="ux-field" style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <input type="checkbox" name="mandatory" defaultChecked={req ? req.mandatory : true} disabled={mandatoryLocked} /> <span>Mandatory</span>
      </label>
      <Field label="What is required" full><input name="description" className="ux-input" defaultValue={req?.description ?? ""} required minLength={3} maxLength={500} /></Field>
      <Field label="Status"><select name="status" className="ux-input ux-select" value={status} onChange={(e) => setStatus(e.target.value)}><Options list={statuses} /></select></Field>
      <Field label="Due by"><input type="date" name="due_on" className="ux-input" defaultValue={req?.due_on ?? ""} /></Field>
      <Field label="Assigned to"><select name="assignee_id" className="ux-input ux-select" defaultValue={req?.assignee_id ?? ""}>
        <option value="">Nobody yet</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label={status === "waived" || status === "not_applicable" ? "Why (required)" : "Note"} full>
        <input name="status_note" className="ux-input" defaultValue={req?.status_note ?? ""} maxLength={1000}
          required={status === "waived" || status === "not_applicable"} minLength={status === "waived" || status === "not_applicable" ? 10 : undefined} /></Field>
    </EditDialog>
  );
}

export function RemoveRequirementButton({ tenderId, id }: { tenderId: string; id: string }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="ux-textbtn" disabled={busy} onClick={() => run(() => saveRequirement(id, tenderId, { removed: true }), "Requirement removed.")}>Remove</button>
      {error ? <span className="ux-overdue" style={{ fontSize: 12 }}> {error}</span> : null}
    </>
  );
}

// ── Documents ─────────────────────────────────────────────────────────────────────────────────

export function UploadDocumentButton({ tenderId, requirements, versionOf, trigger = "Upload document", submittedLocked }: {
  tenderId: string; requirements: { id: string; label: string }[];
  versionOf?: { id: string; category: string; title: string; requirement_id: string | null };
  trigger?: string; submittedLocked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const { toast } = useFeedback();
  async function submit(form: HTMLFormElement) {
    if (!file) return setError("Choose a file.");
    const meta = formValues(form);
    meta.is_submitted_copy = form.querySelector<HTMLInputElement>("[name=is_submitted_copy]")?.checked ?? false;
    if (versionOf) meta.version_of = versionOf.id;
    setBusy(true);
    setError("");
    const decl = { name: file.name, size: file.size, type: file.type };
    const prep = await prepareTenderUpload(tenderId, decl, meta);
    if (!prep.upload) { setBusy(false); return setError(prep.error ?? "The upload could not be prepared."); }
    const { error: upErr } = await createBrowserSupabase().storage.from(BUCKET)
      .uploadToSignedUrl(prep.upload.path, prep.upload.token, file, { contentType: file.type });
    if (upErr) { setBusy(false); return setError("The upload failed. Check the file and try again."); }
    const reg = await registerTenderUpload(tenderId, { path: prep.upload.path, documentId: prep.upload.documentId, name: file.name, type: file.type }, meta);
    setBusy(false);
    if (reg.error) return setError(reg.error);
    toast("Document added.");
    setOpen(false);
    setFile(null);
    router.refresh();
  }
  return (
    <EditDialog title={versionOf ? `New version of ${versionOf.title}` : "Upload document"} trigger={trigger}
      triggerClass={versionOf ? "ux-textbtn" : "ux-textbtn ux-textbtn--strong"} open={open} setOpen={setOpen} busy={busy} error={error}
      onSubmit={submit} submitLabel="Upload"
      intro="PDF, Word, Excel, PowerPoint, JPEG or PNG, up to 20 MB. Macro-enabled Office files are refused. Files are stored privately and checked, but not scanned for viruses: open downloads with normal care.">
      <Field label="File" full><input type="file" className="ux-input" accept={ACCEPT_ATTR} onChange={(e) => setFile(e.target.files?.[0] ?? null)} required /></Field>
      <Field label="Kind"><select name="category" className="ux-input ux-select" defaultValue={versionOf?.category ?? ""} required><Options list={DOCUMENT_CATEGORIES} empty="Choose" /></select></Field>
      <Field label="Title"><input name="title" className="ux-input" defaultValue={versionOf?.title ?? ""} required minLength={3} maxLength={200} /></Field>
      <Field label="For requirement" full><select name="requirement_id" className="ux-input ux-select" defaultValue={versionOf?.requirement_id ?? ""}>
        <option value="">None</option>{requirements.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></Field>
      {submittedLocked ? null : (
        <label className="ux-field ux-full" style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <input type="checkbox" name="is_submitted_copy" /> <span>This is the copy we submit (frozen once the submission is recorded)</span>
        </label>
      )}
    </EditDialog>
  );
}

export function AddLinkButton({ tenderId }: { tenderId: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Add a link" trigger="Add link" open={open} setOpen={setOpen} busy={busy} error={error}
      intro="For a document held elsewhere, such as the notice on a procurement portal. The link is shown, never fetched."
      onSubmit={(f) => run(() => addTenderLink(tenderId, formValues(f)), "Link added.", (r) => { if (!r.error) setOpen(false); })}>
      <Field label="Kind"><select name="category" className="ux-input ux-select" defaultValue="notice" required><Options list={DOCUMENT_CATEGORIES} /></select></Field>
      <Field label="Title"><input name="title" className="ux-input" required minLength={3} maxLength={200} /></Field>
      <Field label="Link" full><input name="external_url" type="url" className="ux-input" placeholder="https://" required maxLength={500} /></Field>
    </EditDialog>
  );
}

export function AttachLibraryButton({ tenderId, library, requirements }: { tenderId: string; library: { id: string; label: string }[]; requirements: { id: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <EditDialog title="Attach a company document" trigger="Attach from company documents" open={open} setOpen={setOpen} busy={busy} error={error}
      intro="The current version is attached. If the document is renewed later, this tender keeps the version attached now."
      onSubmit={(f) => { const v = formValues(f); run(() => attachLibraryDocument(tenderId, String(v.doc ?? ""), String(v.requirement_id ?? "") || null), "Attached.", (r) => { if (!r.error) setOpen(false); }); }}>
      {library.length === 0 ? <p className="ux-muted ux-full" style={{ margin: 0 }}>The company document library is empty. An administrator adds documents under Company documents.</p> : (
        <>
          <Field label="Document" full><select name="doc" className="ux-input ux-select" required defaultValue=""><option value="">Choose</option>
            {library.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
          <Field label="For requirement" full><select name="requirement_id" className="ux-input ux-select" defaultValue="">
            <option value="">None</option>{requirements.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></Field>
        </>
      )}
    </EditDialog>
  );
}

export function DownloadButton({ kind, id, label = "Download" }: { kind: "tender" | "library"; id: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button type="button" className="ux-textbtn" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        const r = await documentDownloadUrl(kind, id);
        setBusy(false);
        if (r.url) window.location.assign(r.url); else setError(r.error ?? "The document could not be opened.");
      }}>{busy ? "Opening…" : label}</button>
      {error ? <span className="ux-overdue" style={{ fontSize: 12 }}> {error}</span> : null}
    </>
  );
}

export function SubmittedCopyToggle({ id, value }: { id: string; value: boolean }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="ux-textbtn" disabled={busy}
        onClick={() => run(() => markSubmittedCopy(id, !value), value ? "No longer marked as submitted." : "Marked as a submitted copy.")}>
        {value ? "Unmark submitted copy" : "Mark as submitted copy"}
      </button>
      {error ? <span className="ux-overdue" style={{ fontSize: 12 }}> {error}</span> : null}
    </>
  );
}

export function ArchiveDocumentButton({ id }: { id: string }) {
  return <ReasonDialog title="Archive document" trigger="Archive" triggerClass="ux-textbtn" min={5} ok="Document archived." submitLabel="Archive"
    intro="The record and the file are kept and listed under archived documents." action={(r) => archiveTenderDocument(id, r)} />;
}

// ── Plan follow-ups (§12.3) ──────────────────────────────────────────────────────────────────

export function PlanFollowUpsButton({ tenderId, suggestions }: { tenderId: string; suggestions: FollowUpSuggestion[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const submit = (form: HTMLFormElement) => {
    const items = suggestions.filter((s) => form.querySelector<HTMLInputElement>(`[name=pick_${s.key}]`)?.checked).map((s) => ({
      kind: s.kind,
      subject: form.querySelector<HTMLInputElement>(`[name=subject_${s.key}]`)?.value ?? s.subject,
      due_on: form.querySelector<HTMLInputElement>(`[name=due_${s.key}]`)?.value ?? s.due_on,
      due_time: s.due_time,
    }));
    run(() => planTenderFollowUps(tenderId, items), "Follow-ups planned.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <EditDialog title="Plan follow-ups" trigger="Plan follow-ups" triggerClass="ux-textbtn ux-textbtn--strong" open={open} setOpen={setOpen}
      busy={busy} error={error} onSubmit={submit} submitLabel="Plan the ticked follow-ups" disabled={suggestions.length === 0} wide
      intro="Suggestions from the tender's dates. Nothing is planned until you tick it; each becomes an ordinary follow-up owned by the tender owner and linked to this tender.">
      {suggestions.length === 0 ? <p className="ux-muted ux-full" style={{ margin: 0 }}>No suggestions: add the key dates first.</p> : suggestions.map((s) => (
        <div key={s.key} className="ux-full" style={{ display: "grid", gridTemplateColumns: "24px 2fr 160px", gap: 8, alignItems: "center" }}>
          <input type="checkbox" name={`pick_${s.key}`} defaultChecked aria-label={`Plan ${s.subject}`} />
          <input name={`subject_${s.key}`} className="ux-input" defaultValue={s.subject} maxLength={200} />
          <input type="date" name={`due_${s.key}`} className="ux-input" defaultValue={s.due_on} />
        </div>
      ))}
    </EditDialog>
  );
}

