"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import {
  assignOpportunityOwner, claimOpportunity, moveOpportunity, reopenOpportunity, saveOpportunity, setOpportunityCollaborators,
  setOpportunityValue, stageGaps, type PipelineActionResult,
} from "@/lib/actions/pipeline";
import { setOrganisationBusiness } from "@/lib/actions/organisations";
import { businessLabel } from "@/lib/business-units";
import {
  CURRENCIES, OPEN_STAGES, STAGE_GAPS, VALUE_STATUSES, reasonsFor, stageLabel, stageOutcome, stagePosition,
} from "@/lib/pipeline/stages";

type Person = { id: string; name: string };
type Contact = { id: string; full_name: string; job_title: string | null };
export type Move = { to_stage: string; kind: string; note_required: boolean };

/** Run an action in a transition so the refreshed page arrives with the result. */
function useAction() {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  function run(fn: () => Promise<PipelineActionResult>, ok: string, after?: (r: PipelineActionResult) => void) {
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

const formValues = (form: HTMLFormElement) => {
  const raw: Record<string, unknown> = {};
  for (const [k, v] of new FormData(form).entries()) if (typeof v === "string") raw[k] = v;
  return raw;
};

function EditDialog({
  title, intro, trigger = "Edit", triggerClass = "ux-textbtn", children, onSubmit, busy, error, open, setOpen, submitLabel = "Save",
  disabled,
}: {
  title: string;
  intro?: ReactNode;
  trigger?: ReactNode;
  triggerClass?: string;
  children: ReactNode;
  onSubmit: (form: HTMLFormElement) => void;
  busy: boolean;
  error: string;
  open: boolean;
  setOpen: (v: boolean) => void;
  submitLabel?: string;
  disabled?: boolean;
}) {
  const id = `dlg-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{trigger}</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy={id} maxWidth={640}>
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

// ── Move (stage change) ────────────────────────────────────────────────────────

export function MoveButton({
  id, reference, stage, moves, value, triggerClass = "ux-btn ux-btn--primary ux-btn--sm", trigger = "Move",
}: {
  id: string;
  reference: string;
  stage: string;
  moves: Move[];
  value: { amount: number | null; currency: string | null };
  triggerClass?: string;
  trigger?: string;
}) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [gaps, setGaps] = useState<string[] | null>(null);
  const { busy, error, setError, run } = useAction();
  const move = moves.find((m) => m.to_stage === to);
  const outcome = to ? stageOutcome(to) : "open";
  const backward = Boolean(move && move.kind === "backward");
  const noteNeeded = Boolean(move?.note_required) || backward || reason === "other";
  const open_ = moves.filter((m) => stageOutcome(m.to_stage) === "open");
  const ends = moves.filter((m) => stageOutcome(m.to_stage) !== "open");

  useEffect(() => {
    setGaps(null);
    setReason("");
    setError("");
    if (!to || stageOutcome(to) === "lost" || stageOutcome(to) === "closed") return;
    let live = true;
    stageGaps(id, to).then((r) => { if (live) setGaps(r.gaps ?? null); });
    return () => { live = false; };
  }, [id, to, setError]);

  const submit = (form: HTMLFormElement) =>
    run(() => moveOpportunity(id, { ...formValues(form), stage: to }), `${reference} moved to ${stageLabel(to)}.`, (r) => {
      if (!r.error) { setOpen(false); setTo(""); }
    });

  return (
    <EditDialog
      title={`Move ${reference}`} open={open} setOpen={(v) => { setOpen(v); if (!v) setTo(""); }} onSubmit={submit} busy={busy}
      error={error} trigger={trigger} triggerClass={triggerClass} submitLabel={to ? `Move to ${stageLabel(to)}` : "Move"} disabled={!to}
      intro={<>Now at <b>{stageLabel(stage)}</b>. Only the moves an administrator has permitted are listed; the database checks them again.</>}
    >
      <label className="ux-field ux-full">
        <span>Move to</span>
        <select className="ux-input ux-select" value={to} onChange={(e) => setTo(e.target.value)} required>
          <option value="">Choose a stage</option>
          {open_.length ? (
            <optgroup label="Pipeline stages">
              {open_.map((m) => (
                <option key={m.to_stage} value={m.to_stage}>
                  {stageLabel(m.to_stage)}{m.kind === "backward" ? " (back)" : ""}
                </option>
              ))}
            </optgroup>
          ) : null}
          {ends.length ? (
            <optgroup label="Close the opportunity">
              {ends.map((m) => <option key={m.to_stage} value={m.to_stage}>{stageLabel(m.to_stage)}</option>)}
            </optgroup>
          ) : null}
        </select>
      </label>

      {to && gaps && gaps.filter((g) => g !== "confirmed_value").length > 0 ? (
        <div className="ux-notice ux-full" role="status">
          <b>Record these first:</b> {gaps.filter((g) => g !== "confirmed_value").map((g) => STAGE_GAPS[g] ?? g).join("; ")}.
        </div>
      ) : null}

      {outcome !== "open" ? (
        <>
          <label className="ux-field">
            <span>Reason</span>
            <select className="ux-input ux-select" name="reason" required value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              {reasonsFor(outcome).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>{outcome === "won" ? "Date they accepted" : "Date closed"}</span>
            <input className="ux-input" type="date" name="actual_close_on" />
          </label>
        </>
      ) : null}

      {outcome === "won" ? (
        <>
          <label className="ux-field">
            <span>Agreed value</span>
            <input className="ux-input" name="confirmed_value" inputMode="decimal" required defaultValue={value.amount ?? ""} />
          </label>
          <label className="ux-field">
            <span>Currency</span>
            <select className="ux-input ux-select" name="currency" defaultValue={value.currency ?? "UGX"}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <p className="ux-muted ux-full" style={{ fontSize: 12, margin: 0 }}>
            Winning records the agreed value only. It creates no invoice, project, agreement or client account.
          </p>
        </>
      ) : null}

      {to ? (
        <label className="ux-field ux-full">
          <span>{noteNeeded ? "Note (required)" : "Note (optional)"}</span>
          <textarea className="ux-input" name="note" rows={3} maxLength={2000} required={noteNeeded}
            placeholder={backward ? "Why is it moving back?" : reason === "other" ? "Explain the reason" : ""} />
        </label>
      ) : null}
    </EditDialog>
  );
}

// ── Sections ───────────────────────────────────────────────────────────────────

export type OppValues = {
  id: string;
  title: string;
  description: string | null;
  contact_id: string | null;
  expected_close_on: string | null;
  next_action: string | null;
  next_action_on: string | null;
  notes: string | null;
};

export function SectionEditor({
  section, opp, contacts = [], trigger, triggerClass,
}: {
  section: "details" | "contact" | "next" | "close" | "notes";
  opp: OppValues;
  contacts?: Contact[];
  trigger?: string;
  triggerClass?: string;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const titles = {
    details: "Title and description", contact: "Primary contact", next: "Next action", close: "Expected close", notes: "Notes",
  };
  const submit = (form: HTMLFormElement) =>
    run(() => saveOpportunity(opp.id, formValues(form)), "Opportunity saved.", (r) => { if (!r.error) setOpen(false); });
  return (
    <EditDialog title={titles[section]} open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error}
      trigger={trigger} triggerClass={triggerClass}>
      {section === "details" ? (
        <>
          <label className="ux-field ux-full">
            <span>Title</span>
            <input className="ux-input" name="title" required minLength={3} maxLength={160} defaultValue={opp.title} />
          </label>
          <label className="ux-field ux-full">
            <span>What they need from this business (20 characters or more from Needs confirmed)</span>
            <textarea className="ux-input" name="description" rows={6} maxLength={4000} defaultValue={opp.description ?? ""} />
          </label>
        </>
      ) : null}
      {section === "contact" ? (
        <label className="ux-field ux-full">
          <span>Primary contact</span>
          <select className="ux-input ux-select" name="contact_id" defaultValue={opp.contact_id ?? ""}>
            <option value="">No contact chosen</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.full_name}{c.job_title ? `, ${c.job_title}` : ""}</option>)}
          </select>
        </label>
      ) : null}
      {section === "next" ? (
        <>
          <label className="ux-field ux-full">
            <span>Next action</span>
            <input className="ux-input" name="next_action" maxLength={300} defaultValue={opp.next_action ?? ""} />
          </label>
          <label className="ux-field">
            <span>Date</span>
            <input className="ux-input" type="date" name="next_action_on" defaultValue={opp.next_action_on ?? ""} />
          </label>
        </>
      ) : null}
      {section === "close" ? (
        <label className="ux-field">
          <span>Expected close (required from Proposal submitted)</span>
          <input className="ux-input" type="date" name="expected_close_on" defaultValue={opp.expected_close_on ?? ""} />
        </label>
      ) : null}
      {section === "notes" ? (
        <label className="ux-field ux-full">
          <span>Notes</span>
          <textarea className="ux-input" name="notes" rows={6} maxLength={8000} defaultValue={opp.notes ?? ""} />
        </label>
      ) : null}
    </EditDialog>
  );
}

export function ValueEditor({
  id, value,
}: {
  id: string;
  value: { value_status: string; estimated_value: number | null; confirmed_value: number | null; currency: string | null };
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(value.value_status);
  const { busy, error, run } = useAction();
  const revising = value.value_status !== "unknown";
  const submit = (form: HTMLFormElement) =>
    run(() => setOpportunityValue(id, formValues(form)), "Value saved.", (r) => { if (!r.error) setOpen(false); });
  return (
    <EditDialog title="Commercial value" open={open} setOpen={(v) => { setOpen(v); setStatus(value.value_status); }}
      onSubmit={submit} busy={busy} error={error}
      intro="An estimate of possible business, not revenue. UGX and USD are kept separate and never converted.">
      <label className="ux-field ux-full">
        <span>Value</span>
        <select className="ux-input ux-select" name="status" value={status} onChange={(e) => setStatus(e.target.value)}>
          {VALUE_STATUSES.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
        </select>
      </label>
      {status !== "unknown" ? (
        <>
          <label className="ux-field">
            <span>Estimate</span>
            <input className="ux-input" name="estimated" inputMode="decimal" required={status === "estimated"}
              defaultValue={value.estimated_value ?? ""} />
          </label>
          <label className="ux-field">
            <span>Currency</span>
            <select className="ux-input ux-select" name="currency" defaultValue={value.currency ?? "UGX"}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </>
      ) : null}
      {status === "confirmed" ? (
        <label className="ux-field">
          <span>Agreed value</span>
          <input className="ux-input" name="confirmed" inputMode="decimal" required defaultValue={value.confirmed_value ?? ""} />
        </label>
      ) : null}
      <label className="ux-field ux-full">
        <span>{revising ? "Why the value changed (required)" : "Note (optional)"}</span>
        <input className="ux-input" name="note" maxLength={2000} required={revising} />
      </label>
    </EditDialog>
  );
}

// ── Ownership ──────────────────────────────────────────────────────────────────

export function OwnerEditor({
  id, ownerId, people, isAdmin, currentUserId, stage,
}: {
  id: string;
  ownerId: string | null;
  people: Person[];
  isAdmin: boolean;
  currentUserId: string;
  stage: string;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const claim = useAction();
  // Staff can act only while unassigned; reassignment is an administrator's.
  if (ownerId && !isAdmin) return null;
  const submit = (form: HTMLFormElement) => {
    const v = formValues(form);
    run(() => assignOpportunityOwner(id, (v.owner_id as string) || null, v.note as string),
      ownerId ? "Owner changed." : "Owner assigned.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
      {!ownerId ? (
        <button type="button" className="ux-textbtn" disabled={claim.busy}
          onClick={() => claim.run(() => claimOpportunity(id), "You now own this opportunity.")}>
          {claim.busy ? "Claiming…" : "Claim"}
        </button>
      ) : null}
      <EditDialog title={ownerId ? "Reassign owner" : "Assign owner"} trigger={ownerId ? "Reassign" : "Assign"} open={open} setOpen={setOpen}
        onSubmit={submit} busy={busy} error={error}
        intro={ownerId ? "Only an administrator can reassign an opportunity that has an owner. The change is recorded in its history." : undefined}>
        <label className="ux-field ux-full">
          <span>Accountable owner</span>
          <select className="ux-input ux-select" name="owner_id" defaultValue={ownerId ?? ""} required={stage !== "opened"}>
            <option value="">{stage === "opened" ? "Not assigned" : "Choose a team member"}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === currentUserId ? " (you)" : ""}</option>)}
          </select>
        </label>
        <label className="ux-field ux-full">
          <span>Note (optional)</span>
          <input className="ux-input" name="note" maxLength={2000} />
        </label>
      </EditDialog>
      {claim.error ? <span className="ux-overdue" style={{ fontSize: 12 }}>{claim.error}</span> : null}
    </span>
  );
}

export function CollaboratorsEditor({
  id, ownerId, value, people,
}: {
  id: string;
  ownerId: string | null;
  value: string[];
  people: Person[];
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const submit = (form: HTMLFormElement) => {
    const chosen = new FormData(form).getAll("people").map(String);
    run(() => setOpportunityCollaborators(id, chosen), "Collaborators saved.", (r) => { if (!r.error) setOpen(false); });
  };
  return (
    <EditDialog title="Collaborators" open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error}
      intro="Colleagues helping the owner. Being a collaborator gives no extra permissions.">
      <div className="ux-field ux-full">
        {people.filter((p) => p.id !== ownerId).map((p) => (
          <label key={p.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
            <input type="checkbox" name="people" value={p.id} defaultChecked={value.includes(p.id)} /> {p.name}
          </label>
        ))}
      </div>
    </EditDialog>
  );
}

// ── Reopen (admin) ─────────────────────────────────────────────────────────────

export function ReopenButton({ id, reference, previous }: { id: string; reference: string; previous: string | null }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const fallback = previous && previous !== "opened" ? previous : "discovery";
  const submit = (form: HTMLFormElement) =>
    run(() => reopenOpportunity(id, formValues(form)), `${reference} reopened.`, (r) => { if (!r.error) setOpen(false); });
  return (
    <EditDialog title={`Reopen ${reference}`} trigger="Reopen" triggerClass="ux-btn ux-btn--secondary ux-btn--sm" open={open}
      setOpen={setOpen} onSubmit={submit} busy={busy} error={error} submitLabel="Reopen"
      intro="Administrators only. The outcome and close date are cleared; the history keeps the closing record and this reason.">
      <label className="ux-field ux-full">
        <span>Reopen at</span>
        <select className="ux-input ux-select" name="stage" defaultValue={fallback}>
          {OPEN_STAGES.filter((s) => s.value !== "opened").map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
      <label className="ux-field ux-full">
        <span>Reason (at least 10 characters)</span>
        <textarea className="ux-input" name="reason" rows={3} minLength={10} maxLength={2000} required />
      </label>
    </EditDialog>
  );
}

// ── After a win: optional, manual relationship update ─────────────────────────

/**
 * Changes only the relationship status, through the existing audited organisation
 * action; the account owner and notes already recorded are passed through unchanged.
 */
export function RelationshipPrompt({
  orgId, orgName, business, current, accountOwnerId, notes,
}: {
  orgId: string;
  orgName: string;
  business: string;
  current: string | null;
  accountOwnerId: string | null;
  notes: string | null;
}) {
  const { busy, error, run } = useAction();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || current === "active_client") return null;
  return (
    <div className="ux-notice" role="status" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ flex: 1, minWidth: 240 }}>
        <b>Won.</b> Do you want to record {orgName} as an active client of {businessLabel(business)}?
        {current ? <span className="ux-muted"> Currently: {current.replaceAll("_", " ")}.</span> : null} Nothing changes unless you choose to.
        {error ? <span className="ux-overdue" style={{ display: "block" }}>{error}</span> : null}
      </span>
      <button type="button" className="ux-btn ux-btn--primary ux-btn--sm" disabled={busy}
        onClick={() => run(async () => {
          const r = await setOrganisationBusiness(orgId, { business, status: "active_client", owner: accountOwnerId, notes });
          return r as PipelineActionResult;
        }, "Relationship updated.")}>
        {busy ? "Saving…" : "Record as active client"}
      </button>
      <button type="button" className="ux-btn ux-btn--secondary ux-btn--sm" onClick={() => setDismissed(true)}>Not now</button>
    </div>
  );
}

/** Stage options in order, for filters. */
export const STAGE_ORDER = (a: string, b: string) => stagePosition(a) - stagePosition(b);
