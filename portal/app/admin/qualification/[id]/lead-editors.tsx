"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import {
  linkSalesLeadOrganisation, saveSalesLead, setSalesLeadArchived, setSalesLeadBusinesses, setSalesLeadFit,
  setSalesLeadPriority, setSalesLeadStatus, verifySalesLeadInfo, type LeadActionResult, type OpenLead,
} from "@/lib/actions/sales-leads";
import { businessLabel } from "@/lib/business-units";
import { PRIORITY_LABELS } from "@/lib/sales-leads/vocab";
import { FIT_BAND_LABELS, FIT_CRITERIA, FIT_OVERRIDES, FIT_RATINGS, FIT_RATING_LABELS, explainFit } from "@/lib/sales-leads/fit";
import {
  BUDGET_STATUSES, CURRENCIES, DECISION_STATUSES, DISQUALIFY_REASONS, HOLD_REASONS, INFO_ORIGINS, LEAD_SOURCES,
  LEAD_STATUSES, QUALIFICATION_GAPS, SETTABLE_STATUSES, TIMELINES, labelOf,
} from "@/lib/sales-leads/vocab";
import OrganisationForm, { type OrganisationValues } from "../../organisations/organisation-form";
import BusinessPicker, { type PickedBusiness } from "../business-picker";

type Person = { id: string; name: string };
type Contact = { id: string; full_name: string; job_title: string | null };

export type LeadValues = {
  id: string;
  title: string;
  source: string;
  source_detail: string | null;
  enquiry: boolean;
  status: string;
  organization_id: string | null;
  contact_id: string | null;
  decision_maker_contact_id: string | null;
  owner_id: string | null;
  needs: string | null;
  budget_status: string;
  budget_min: string | null;
  budget_max: string | null;
  currency: string | null;
  timeline: string;
  decision_date: string | null;
  decision_status: string;
  next_action: string | null;
  next_action_on: string | null;
  notes: string | null;
  info_origin: string;
};

/** Run an action in a transition so the refreshed page arrives with the result. */
function useAction() {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  function run(fn: () => Promise<LeadActionResult>, ok: string, after?: (r: LeadActionResult) => void | boolean) {
    setError("");
    start(async () => {
      const r = await fn();
      if (after && after(r) === false) return;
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

function EditDialog({
  title, intro, trigger = "Edit", triggerClass = "ux-textbtn", children, onSubmit, busy, error, open, setOpen, submitLabel = "Save",
}: {
  title: string;
  intro?: ReactNode;
  trigger?: string;
  triggerClass?: string;
  children: ReactNode;
  onSubmit: (form: HTMLFormElement) => void;
  busy: boolean;
  error: string;
  open: boolean;
  setOpen: (v: boolean) => void;
  submitLabel?: string;
}) {
  const id = `dlg-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{trigger}</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy={id} maxWidth={680}>
          <>
            <h3 id={id}>{title}</h3>
            {intro ? <p className="ux-desc">{intro}</p> : null}
            <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); onSubmit(e.currentTarget); }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <div className="ux-formgrid">{children}</div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className="ux-btn ux-btn--primary" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </>
  );
}

const formValues = (form: HTMLFormElement) => {
  const raw: Record<string, unknown> = {};
  for (const [k, v] of new FormData(form).entries()) if (typeof v === "string") raw[k] = v;
  return raw;
};

// ── Section editors (only the fields shown are sent) ────────────────────────────

export type Section = "basics" | "contact" | "needs" | "budget" | "decision" | "next" | "notes";

export function SectionEditor({
  section, lead, contacts = [], people = [], trigger, triggerClass,
}: {
  section: Section;
  lead: LeadValues;
  contacts?: Contact[];
  people?: Person[];
  trigger?: string;
  triggerClass?: string;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const submit = (form: HTMLFormElement) =>
    run(() => saveSalesLead(lead.id, formValues(form)), "Lead saved.", (r) => { if (!r.error) setOpen(false); });
  const titles: Record<Section, string> = {
    basics: "Lead and source", contact: "Contact", needs: "Their needs", budget: "Budget and timing",
    decision: "Decision", next: "Owner and next action", notes: "Qualification notes",
  };
  const contactOptions = (name: string, value: string | null, empty: string) => (
    <select className="ux-input ux-select" name={name} defaultValue={value ?? ""}>
      <option value="">{empty}</option>
      {contacts.map((c) => <option key={c.id} value={c.id}>{c.full_name}{c.job_title ? `, ${c.job_title}` : ""}</option>)}
    </select>
  );

  return (
    <EditDialog
      title={titles[section]} open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error}
      trigger={trigger} triggerClass={triggerClass}
      intro={section === "budget" || section === "decision" ? "Choose “Not yet known” rather than guessing. Unknown never counts against the prospect." : undefined}
    >
      {section === "basics" ? (
        <>
          <label className="ux-field ux-full">
            <span>What they may need</span>
            <input className="ux-input" name="title" required minLength={3} maxLength={160} defaultValue={lead.title} />
          </label>
          {lead.enquiry ? (
            <div className="ux-field"><span>Source</span>Website enquiry</div>
          ) : (
            <label className="ux-field">
              <span>Source</span>
              <select className="ux-input ux-select" name="source" defaultValue={lead.source}>
                {LEAD_SOURCES.filter((s) => s.value !== "website_enquiry").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          )}
          <label className="ux-field">
            <span>Source details</span>
            <input className="ux-input" name="source_detail" maxLength={300} defaultValue={lead.source_detail ?? ""} />
          </label>
          <label className="ux-field ux-full">
            <span>Where the information came from</span>
            <select className="ux-input ux-select" name="info_origin" defaultValue={lead.info_origin}>
              {INFO_ORIGINS.filter((o) => o.value !== "enquiry_form" || lead.enquiry).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        </>
      ) : null}
      {section === "contact" ? (
        <label className="ux-field ux-full">
          <span>Main contact</span>
          {contactOptions("contact_id", lead.contact_id, "No contact chosen")}
        </label>
      ) : null}
      {section === "needs" ? (
        <label className="ux-field ux-full">
          <span>Their needs and the business problem</span>
          <textarea className="ux-input" name="needs" rows={6} maxLength={4000} defaultValue={lead.needs ?? ""} />
        </label>
      ) : null}
      {section === "budget" ? (
        <>
          <label className="ux-field">
            <span>Budget</span>
            <select className="ux-input ux-select" name="budget_status" defaultValue={lead.budget_status}>
              {BUDGET_STATUSES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>Currency</span>
            <select className="ux-input ux-select" name="currency" defaultValue={lead.currency ?? "UGX"}>
              {CURRENCIES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>From (estimated or confirmed only)</span>
            <input className="ux-input" name="budget_min" inputMode="decimal" defaultValue={lead.budget_min ?? ""} />
          </label>
          <label className="ux-field">
            <span>To</span>
            <input className="ux-input" name="budget_max" inputMode="decimal" defaultValue={lead.budget_max ?? ""} />
          </label>
          <label className="ux-field ux-full">
            <span>When they expect to buy</span>
            <select className="ux-input ux-select" name="timeline" defaultValue={lead.timeline}>
              {TIMELINES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        </>
      ) : null}
      {section === "decision" ? (
        <>
          <label className="ux-field ux-full">
            <span>Decision making</span>
            <select className="ux-input ux-select" name="decision_status" defaultValue={lead.decision_status}>
              {DECISION_STATUSES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>Decision maker</span>
            {contacts.length ? contactOptions("decision_maker_contact_id", lead.decision_maker_contact_id, "Not known") : (
              <span className="ux-muted">Link an organisation and add its contacts first.</span>
            )}
          </label>
          <label className="ux-field">
            <span>Expected decision date</span>
            <input className="ux-input" type="date" name="decision_date" defaultValue={lead.decision_date ?? ""} />
          </label>
        </>
      ) : null}
      {section === "next" ? (
        <>
          <label className="ux-field">
            <span>Owner</span>
            <select className="ux-input ux-select" name="owner_id" defaultValue={lead.owner_id ?? ""}>
              <option value="">Not assigned</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>Date</span>
            <input className="ux-input" type="date" name="next_action_on" defaultValue={lead.next_action_on ?? ""} />
          </label>
          <label className="ux-field ux-full">
            <span>Next action</span>
            <input className="ux-input" name="next_action" maxLength={300} defaultValue={lead.next_action ?? ""} placeholder="e.g. Send a proposal outline to the GM" />
          </label>
        </>
      ) : null}
      {section === "notes" ? (
        <label className="ux-field ux-full">
          <span>Notes and evidence</span>
          <textarea className="ux-input" name="notes" rows={8} maxLength={8000} defaultValue={lead.notes ?? ""} />
        </label>
      ) : null}
    </EditDialog>
  );
}

// ── Businesses ──────────────────────────────────────────────────────────────────

export function BusinessesEditor({ leadId, value }: { leadId: string; value: PickedBusiness[] }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<PickedBusiness[]>(value);
  const { busy, error, run } = useAction();
  return (
    <EditDialog
      title="Synergy businesses" open={open} busy={busy} error={error}
      setOpen={(v) => { setOpen(v); if (v) setPicked(value); }}
      intro="Tick every business that could serve this prospect, note the services, and mark the one that leads."
      onSubmit={() => run(() => setSalesLeadBusinesses(leadId, picked), "Businesses saved.", (r) => { if (!r.error) setOpen(false); })}
    >
      <div className="ux-full"><BusinessPicker value={picked} onChange={setPicked} /></div>
    </EditDialog>
  );
}

// ── Fit assessment ──────────────────────────────────────────────────────────────

export function FitEditor({
  leadId, ratings, notes, override, overrideReason,
}: {
  leadId: string;
  ratings: Record<string, string>;
  notes: string | null;
  override: string | null;
  overrideReason: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>(ratings);
  const [ov, setOv] = useState(override ?? "");
  const { busy, error, run } = useAction();
  const preview = explainFit(draft);
  return (
    <EditDialog
      title="Fit assessment" trigger="Assess" open={open} busy={busy} error={error} submitLabel="Save assessment"
      setOpen={(v) => { setOpen(v); if (v) { setDraft(ratings); setOv(override ?? ""); } }}
      intro="Rate what you know. Leave anything you have not found out as “Not yet known”: it is never counted against the prospect."
      onSubmit={(form) => run(() => setSalesLeadFit(leadId, { ...draft, ...formValues(form), fit_override: ov }), "Fit assessment saved.", (r) => { if (!r.error) setOpen(false); })}
    >
      {FIT_CRITERIA.map((c) => (
        <label key={c.key} className="ux-field">
          <span>{c.label}: {c.question}</span>
          <select className="ux-input ux-select" value={draft[c.key] ?? "unknown"} onChange={(e) => setDraft({ ...draft, [c.key]: e.target.value })}>
            {FIT_RATINGS.map((r) => <option key={r} value={r}>{FIT_RATING_LABELS[r]}</option>)}
          </select>
        </label>
      ))}
      <div className="ux-notice ux-full" role="status" style={{ marginBottom: 0 }}>
        <b>{FIT_BAND_LABELS[preview.band]}.</b> {preview.reason} {preview.summary ? `(${preview.summary}.)` : ""}
      </div>
      <label className="ux-field ux-full">
        <span>Evidence for these ratings</span>
        <textarea className="ux-input" name="fit_notes" rows={3} maxLength={4000} defaultValue={notes ?? ""} />
      </label>
      <p className="ux-formsec">Override (optional)</p>
      <label className="ux-field">
        <span>Fit band to use instead</span>
        <select className="ux-input ux-select" value={ov} onChange={(e) => setOv(e.target.value)}>
          <option value="">No override: use the rules</option>
          {FIT_OVERRIDES.map((b) => <option key={b} value={b}>{FIT_BAND_LABELS[b]}</option>)}
        </select>
      </label>
      <label className="ux-field">
        <span>Why (required for an override)</span>
        <input className="ux-input" name="fit_override_reason" maxLength={1000} disabled={!ov} required={Boolean(ov)} minLength={5} defaultValue={overrideReason ?? ""} />
      </label>
    </EditDialog>
  );
}

// ── Status ──────────────────────────────────────────────────────────────────────

export function StatusChanger({ leadId, status, gaps }: { leadId: string; status: string; gaps: string[] }) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState("");
  const { busy, error, setError, run } = useAction();
  const choices = status === "disqualified" ? SETTABLE_STATUSES.filter((s) => s.value === "assessing") : SETTABLE_STATUSES.filter((s) => s.value !== status);
  const reasons = next === "on_hold" ? HOLD_REASONS : next === "disqualified" ? DISQUALIFY_REASONS : null;
  return (
    <EditDialog
      title={status === "disqualified" ? "Reopen this lead" : "Change status"}
      trigger={status === "disqualified" ? "Reopen" : "Change status"} triggerClass="ux-btn ux-btn--primary"
      open={open} busy={busy} error={error} submitLabel="Change status"
      setOpen={(v) => { setOpen(v); setError(""); if (v) setNext(choices[0]?.value ?? ""); }}
      intro="Qualifying a lead never marks it won and never creates a client account. Qualified leads become opportunities through Create opportunities."
      onSubmit={(form) => run(() => setSalesLeadStatus(leadId, { status: next, ...formValues(form) }), "Status changed.", (r) => { if (!r.error) setOpen(false); })}
    >
      <label className="ux-field ux-full">
        <span>New status</span>
        <select className="ux-input ux-select" value={next} onChange={(e) => setNext(e.target.value)}>
          {choices.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
      {next === "qualified" && gaps.length > 0 && !error ? (
        <div className="ux-notice ux-full" role="status" style={{ marginBottom: 0 }}>
          <b>Still needed to qualify:</b> {gaps.map((g) => QUALIFICATION_GAPS[g] ?? g).join("; ")}.
        </div>
      ) : null}
      {reasons ? (
        <label className="ux-field ux-full">
          <span>Reason</span>
          <select className="ux-input ux-select" name="reason" required defaultValue="">
            <option value="" disabled>Choose a reason</option>
            {reasons.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      ) : null}
      <label className="ux-field ux-full">
        <span>{status === "disqualified" ? "Why it is being reopened (required)" : "Note (optional)"}</span>
        <textarea className="ux-input" name="note" rows={3} maxLength={2000} required={status === "disqualified"} />
      </label>
    </EditDialog>
  );
}

// ── Verification and archive ─────────────────────────────────────────────────────

/** Lead priority, 1 (low) to 5 (high) (migration 073). */
export function PrioritySelect({ leadId, value }: { leadId: string; value: number | null }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <select className="ux-input ux-select" style={{ maxWidth: 180 }} aria-label="Priority" disabled={busy} value={value ?? ""}
        onChange={(e) => {
          const v = e.target.value === "" ? null : Number(e.target.value);
          run(() => setSalesLeadPriority(leadId, v), v === null ? "Priority cleared." : "Priority saved.");
        }}>
        <option value="">Not set</option>
        {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{PRIORITY_LABELS[n]}</option>)}
      </select>
      {error ? <span className="ux-notice--error" role="alert"> {error}</span> : null}
    </>
  );
}

export function VerifyButton({ leadId }: { leadId: string }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="ux-btn ux-btn--secondary ux-btn--sm" disabled={busy}
        onClick={() => run(() => verifySalesLeadInfo(leadId), "Marked as checked.")}>
        {busy ? "Saving…" : "I have checked this information"}
      </button>
      {error ? <span className="ux-notice--error" role="alert"> {error}</span> : null}
    </>
  );
}

export function ArchiveButton({ leadId, archived }: { leadId: string; archived: boolean }) {
  const { confirm: askConfirm, toast } = useFeedback();
  const router = useRouter();
  const [busy, start] = useTransition();
  async function go() {
    const ok = await askConfirm({
      title: archived ? "Restore this lead?" : "Archive this lead?",
      body: archived
        ? "It returns to the lead lists and can be worked again."
        : "It is hidden from the lead lists and cannot be changed until restored. Nothing is deleted, and the history is kept.",
      confirmLabel: archived ? "Restore" : "Archive",
      destructive: !archived,
    });
    if (!ok) return;
    start(async () => {
      const r = await setSalesLeadArchived(leadId, !archived);
      if (r.error) toast(r.error, "error");
      else {
        toast(archived ? "Lead restored." : "Lead archived.");
        router.refresh();
      }
    });
  }
  return (
    <button type="button" className={archived ? "ux-btn ux-btn--secondary" : "ux-textbtn ux-textbtn--danger"} onClick={go} disabled={busy}>
      {archived ? "Restore" : "Archive"}
    </button>
  );
}

// ── Organisation ────────────────────────────────────────────────────────────────

export function OrganisationLinker({
  leadId, currentOrgId, organisations, suggestions, hasEnquiry, enquirer, people, qualified,
}: {
  leadId: string;
  currentOrgId: string | null;
  organisations: { id: string; name: string }[];
  suggestions: { id: string; name: string; reasons: string }[];
  hasEnquiry: boolean;
  enquirer: { name: string; email: string; phone: string | null } | null;
  people: Person[];
  qualified: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [org, setOrg] = useState(currentOrgId ?? "");
  const [addEnquirer, setAddEnquirer] = useState(hasEnquiry);
  const [dupes, setDupes] = useState<OpenLead[] | null>(null);
  const { busy, error, setError, run } = useAction();

  function link(id: string | null, confirm = false) {
    run(
      () => linkSalesLeadOrganisation(leadId, id, { addEnquirer: Boolean(id) && hasEnquiry && addEnquirer, confirmDuplicate: confirm }),
      id ? "Organisation linked." : "Organisation removed.",
      (r) => {
        if (r.duplicates) { setDupes(r.duplicates); return false; }
        if (!r.error) { setOpen(false); setDupes(null); }
      },
    );
  }

  const defaults: Partial<OrganisationValues> | undefined = enquirer
    ? { name: enquirer.name, kind: "organisation", public_email: null, public_phone: null, lead_source: "website_enquiry" }
    : undefined;

  return (
    <>
      <button type="button" className="ux-textbtn ux-textbtn--strong" onClick={() => { setOpen(true); setError(""); setDupes(null); setOrg(currentOrgId ?? ""); }}>
        {currentOrgId ? "Change" : "Link an organisation"}
      </button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy="link-org-title" maxWidth={640}>
          <>
            <h3 id="link-org-title">Organisation</h3>
            <p className="ux-desc">
              Choose who this lead is for. Nothing is linked or merged automatically: suggestions are only matches on
              name, email or phone for you to check.
            </p>
            {error ? <div className="ux-notice ux-notice--error" role="alert" style={{ marginTop: 16 }}>{error}</div> : null}
            {dupes ? (
              <div style={{ marginTop: 16 }}>
                <div className="ux-notice" role="alert"><b>This organisation already has an open lead.</b> Open it if it is the same need.</div>
                <div className="ux-dupes">
                  {dupes.map((d) => (
                    <Link key={d.id} href={`/admin/qualification/${d.id}`} className="ux-row ux-row--plain">
                      <span className="ux-row-main">{d.reference} · {d.title}<small>{d.businesses.map(businessLabel).join(", ") || "No business chosen yet"}</small></span>
                      <span className="ux-row-end ux-muted">{labelOf(LEAD_STATUSES, d.status)}</span>
                    </Link>
                  ))}
                </div>
                <div className="ux-dialog-actions">
                  <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setDupes(null)}>Back</button>
                  <button type="button" className="ux-btn ux-btn--primary" disabled={busy} onClick={() => link(org || null, true)}>Link anyway</button>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 16 }}>
                {suggestions.length > 0 ? (
                  <>
                    <p className="ux-muted" style={{ fontSize: 12, margin: "0 0 6px" }}>Possible matches</p>
                    <div className="ux-dupes">
                      {suggestions.map((s) => (
                        <label key={s.id} className="ux-row ux-row--pick">
                          <input type="radio" name="org-suggestion" checked={org === s.id} onChange={() => setOrg(s.id)} />
                          <span className="ux-row-main">{s.name}<small>{s.reasons}</small></span>
                          <Link href={`/admin/organisations/${s.id}`} className="ux-row-end">View</Link>
                        </label>
                      ))}
                    </div>
                  </>
                ) : null}
                <label className="ux-field" style={{ marginTop: 16 }}>
                  <span>Any organisation</span>
                  <select className="ux-input ux-select" value={org} onChange={(e) => setOrg(e.target.value)}>
                    <option value="">Choose an organisation</option>
                    {organisations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </label>
                {hasEnquiry ? (
                  <label style={{ display: "flex", gap: 8, marginTop: 14, fontSize: 13.5 }}>
                    <input type="checkbox" checked={addEnquirer} onChange={(e) => setAddEnquirer(e.target.checked)} />
                    <span>
                      Add the enquirer{enquirer ? ` (${enquirer.name})` : ""} as a contact of this organisation and make them the lead&apos;s contact.
                      An existing contact with the same email is reused. No portal account is created.
                    </span>
                  </label>
                ) : null}
                <div className="ux-dialog-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                  <span style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <OrganisationForm
                      people={people} triggerLabel="Create a new organisation" triggerClass="ux-btn ux-btn--secondary"
                      defaults={defaults}
                      onCreated={async (id) => { setOrg(id); link(id); }}
                    />
                    {currentOrgId && !qualified ? (
                      <button type="button" className="ux-textbtn ux-textbtn--danger" disabled={busy} onClick={() => link(null)}>Remove link</button>
                    ) : null}
                  </span>
                  <span style={{ display: "flex", gap: 10 }}>
                    <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                    <button type="button" className="ux-btn ux-btn--primary" disabled={busy || !org} onClick={() => link(org)}>
                      {busy ? "Saving…" : "Link organisation"}
                    </button>
                  </span>
                </div>
              </div>
            )}
          </>
        </Dialog>
      )}
    </>
  );
}

