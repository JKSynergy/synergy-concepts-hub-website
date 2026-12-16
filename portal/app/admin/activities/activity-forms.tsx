"use client";

// Forms and buttons for activities and follow-ups (Client Acquisition, Phase 4).
// Each one calls a server action in lib/actions/activities.ts; the database
// functions check every permission again. Hiding a button is a convenience only.
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import {
  archiveActivity, assignActivity, cancelActivity, completeActivity, createActivity, markNoticesRead, reopenActivity,
  rescheduleActivity, saveNotificationPreferences, setActivityLinks, updateActivity, type ActivityActionResult,
} from "@/lib/actions/activities";
import { BUSINESS_UNITS } from "@/lib/business-units";
import { addDays, isoToKampalaLocal, todayInKampala } from "@/lib/activities/dates";
import {
  ACTIVITY_KINDS, DIRECTIONS, DIRECTION_LABELS, HAS_DIRECTION, KIND_LABELS, OUTCOME_REQUIRED, PREFERENCE_KEYS,
  PREFERENCE_LABELS, PRIORITIES, PRIORITY_LABELS, RECORD_ONLY, type ActivityKind, type PreferenceKey,
} from "@/lib/activities/vocab";
import type { PickerData } from "@/lib/activities/load";

type Person = { id: string; name: string };

function useAction() {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  function run(fn: () => Promise<ActivityActionResult>, ok: string, after?: (r: ActivityActionResult) => void) {
    setError("");
    start(async () => {
      const r = await fn();
      if (r.error) {
        setError(r.error);
        return;
      }
      after?.(r);
      toast(ok);
      router.refresh();
    });
  }
  return { busy, error, setError, run };
}

const formValues = (form: HTMLFormElement) => {
  const raw: Record<string, unknown> = {};
  const fd = new FormData(form);
  for (const k of new Set(fd.keys())) {
    const all = fd.getAll(k).filter((v): v is string => typeof v === "string");
    raw[k] = ["contacts", "leads", "opportunities", "tenders"].includes(k) ? all : all[0];
  }
  return raw;
};

function FormDialog({
  title, intro, trigger, triggerClass = "ux-btn ux-btn--secondary ux-btn--sm", children, onSubmit, busy, error, open, setOpen,
  submitLabel = "Save", danger,
}: {
  title: string; intro?: ReactNode; trigger: ReactNode; triggerClass?: string; children: ReactNode;
  onSubmit: (form: HTMLFormElement) => void; busy: boolean; error: string; open: boolean; setOpen: (v: boolean) => void;
  submitLabel?: string; danger?: boolean;
}) {
  const id = `dlg-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{trigger}</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy={id} maxWidth={680}>
          <>
            <h3 id={id}>{title}</h3>
            {intro ? <div className="ux-desc">{intro}</div> : null}
            <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); onSubmit(e.currentTarget); }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <div className="ux-formgrid">{children}</div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className={`ux-btn ${danger ? "ux-btn--danger" : "ux-btn--primary"}`} disabled={busy}>
                  {busy ? "Saving…" : submitLabel}
                </button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </>
  );
}

function Field({ label, children, full, hint }: { label: string; children: ReactNode; full?: boolean; hint?: ReactNode }) {
  return (
    <label className={`ux-field${full ? " ux-full" : ""}`}>
      <span>{label}</span>
      {children}
      {hint ? <small className="ux-muted">{hint}</small> : null}
    </label>
  );
}

function PeopleSelect({ name, people, value, label = "Owner" }: { name: string; people: Person[]; value?: string; label?: string }) {
  return (
    <Field label={label}>
      <select name={name} className="ux-input ux-select" defaultValue={value} required>
        {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </Field>
  );
}

function DueFields({ day = addDays(todayInKampala(), 1), time = "", prefix = "" }: { day?: string; time?: string; prefix?: string }) {
  return (
    <>
      <Field label="Due date"><input type="date" name={`${prefix}due_on`} className="ux-input" defaultValue={day} min={todayInKampala()} required /></Field>
      <Field label="Time (optional)" hint="Kampala time. Without a time it is due by the end of the day.">
        <input type="time" name={`${prefix}due_time`} className="ux-input" defaultValue={time} />
      </Field>
    </>
  );
}

function LinkChecklist({ title, name, options, selected }: {
  title: string; name: string; options: { id: string; label: string }[]; selected: string[];
}) {
  if (options.length === 0) return null;
  return (
    <fieldset className="ux-field ux-full" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ fontSize: 13, marginBottom: 4 }}>{title}</legend>
      <div style={{ maxHeight: 140, overflowY: "auto", border: "1px solid var(--ux-line)", padding: "6px 10px", display: "grid", gap: 4 }}>
        {options.map((o) => (
          <label key={o.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
            <input type="checkbox" name={name} value={o.id} defaultChecked={selected.includes(o.id)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ── Log an activity / plan a follow-up ──────────────────────────────────────────

export type Preset = {
  organization_id?: string | null;
  contacts?: string[];
  leads?: string[];
  opportunities?: string[];
  tenders?: string[];
  business?: string | null;
};

export function NewActivityButton({
  mode, pickers, people, currentUserId, preset = {}, trigger, triggerClass,
}: {
  mode: "completed" | "planned";
  pickers: PickerData;
  people: Person[];
  currentUserId: string;
  preset?: Preset;
  trigger?: string;
  triggerClass?: string;
}) {
  const planned = mode === "planned";
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ActivityKind>(planned ? "call" : "note");
  const [org, setOrg] = useState(preset.organization_id ?? "");
  const [nextFor, setNextFor] = useState("");
  const { busy, error, run } = useAction();
  const orgLocked = Boolean(preset.organization_id);
  const kinds = ACTIVITY_KINDS.filter((k) => !(planned && RECORD_ONLY.has(k)));

  const options = useMemo(() => ({
    contacts: org ? pickers.contacts.filter((c) => c.organization_id === org) : [],
    leads: pickers.leads.filter((l) => (org ? l.organization_id === org : !l.organization_id || (preset.leads ?? []).includes(l.id))),
    opportunities: org ? pickers.opportunities.filter((o) => o.organization_id === org) : [],
    tenders: org ? (pickers.tenders ?? []).filter((t) => t.organization_id === org) : [],
  }), [org, pickers, preset.leads]);
  const nextOptions = [
    ...options.opportunities.map((o) => ({ v: `opportunity:${o.id}`, l: `Opportunity ${o.label}` })),
    ...options.leads.map((l) => ({ v: `sales_lead:${l.id}`, l: `Lead ${l.label}` })),
  ];
  const oneOpp = (preset.opportunities ?? []).length === 1 ? pickers.opportunities.find((o) => o.id === preset.opportunities![0]) : null;

  const submit = (form: HTMLFormElement) => {
    const raw: Record<string, unknown> = { ...formValues(form), status: mode };
    if (orgLocked) raw.organization_id = preset.organization_id;
    run(() => createActivity(raw), planned ? "Follow-up planned." : "Activity recorded.", () => { setOpen(false); setNextFor(""); });
  };

  return (
    <FormDialog
      title={planned ? "Plan a follow-up" : "Log an activity"}
      intro={planned
        ? "Something someone will do later. It appears in their follow-ups and on the linked records."
        : "Something that already happened: a call, meeting, email or note. It appears on the linked records' timelines."}
      trigger={trigger ?? (planned ? "Plan follow-up" : "Log activity")}
      triggerClass={triggerClass ?? (planned ? "ux-btn ux-btn--primary ux-btn--sm" : "ux-btn ux-btn--secondary ux-btn--sm")}
      open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error}
      submitLabel={planned ? "Plan follow-up" : "Record activity"}
    >
      <Field label="Kind">
        <select name="kind" className="ux-input ux-select" value={kind} onChange={(e) => setKind(e.target.value as ActivityKind)}>
          {kinds.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
        </select>
      </Field>
      {HAS_DIRECTION.has(kind) ? (
        <Field label="Direction (optional)">
          <select name="direction" className="ux-input ux-select" defaultValue="">
            <option value="">Not recorded</option>
            {DIRECTIONS.map((d) => <option key={d} value={d}>{DIRECTION_LABELS[d]}</option>)}
          </select>
        </Field>
      ) : <span />}
      <Field label="Subject" full>
        <input name="subject" className="ux-input" required minLength={3} maxLength={200}
          placeholder={planned ? "Call the general manager about dates" : "Spoke with the general manager"} />
      </Field>
      {orgLocked ? null : (
        <Field label="Organisation" full hint="Leave empty only for a lead that has no organisation yet.">
          <select name="organization_id" className="ux-input ux-select" value={org} onChange={(e) => setOrg(e.target.value)}>
            <option value="">No organisation (lead only)</option>
            {pickers.organisations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </Field>
      )}
      <LinkChecklist title="Contacts" name="contacts" options={options.contacts} selected={preset.contacts ?? []} />
      <LinkChecklist title="Leads" name="leads" options={options.leads} selected={preset.leads ?? []} />
      <LinkChecklist title="Opportunities" name="opportunities" options={options.opportunities} selected={preset.opportunities ?? []} />
      <LinkChecklist title="Tenders" name="tenders" options={options.tenders} selected={preset.tenders ?? []} />
      {planned ? (
        <>
          <DueFields />
          <PeopleSelect name="owner_id" people={people} value={currentUserId} />
          <Field label="Priority">
            <select name="priority" className="ux-input ux-select" defaultValue="normal">
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
            </select>
          </Field>
        </>
      ) : (
        <>
          <Field label="When it happened" hint="Kampala time.">
            <input type="datetime-local" name="occurred_at" className="ux-input" defaultValue={isoToKampalaLocal(new Date())} />
          </Field>
          <span />
          <Field label={OUTCOME_REQUIRED.has(kind) ? "Outcome" : "Outcome (optional)"} full>
            <textarea name="outcome" className="ux-input" rows={2} required={OUTCOME_REQUIRED.has(kind)} maxLength={4000} />
          </Field>
        </>
      )}
      {kind === "meeting" && !planned ? (
        <>
          <Field label="Started (optional)"><input type="datetime-local" name="starts_at" className="ux-input" /></Field>
          <Field label="Ended (optional)"><input type="datetime-local" name="ends_at" className="ux-input" /></Field>
        </>
      ) : null}
      <Field label="Business (optional)">
        <select name="business" className="ux-input ux-select" defaultValue={preset.business ?? oneOpp?.business ?? ""}>
          <option value="">Not specific to one business</option>
          {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
        </select>
      </Field>
      <span />
      <Field label="Details (optional)" full>
        <textarea name="details" className="ux-input" rows={3} maxLength={8000} />
      </Field>
      {planned && nextOptions.length ? (
        <Field label="Also make this the next action" full
          hint="Optional. The record must also be ticked above. Replaces its next action and date; nothing else on the record changes.">
          <select name="next_action_for" className="ux-input ux-select" value={nextFor} onChange={(e) => setNextFor(e.target.value)}>
            <option value="">No, leave the next action as it is</option>
            {nextOptions.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
          </select>
        </Field>
      ) : null}
    </FormDialog>
  );
}

// ── Lifecycle buttons for one activity ──────────────────────────────────────────

export type ActivityLite = {
  id: string; reference: string; kind: string; status: string; subject: string; details: string | null;
  priority: string; direction: string | null; business: string | null; outcome: string | null; occurred_at: string | null;
  due_on: string | null; due_time: string | null; owner_id: string;
  links: { kind: string; id: string; label?: string }[];
};

export function CompleteButton({ a, nextOptions = [] }: { a: ActivityLite; nextOptions?: { v: string; l: string }[] }) {
  const [open, setOpen] = useState(false);
  const [planNext, setPlanNext] = useState(false);
  const { busy, error, run } = useAction();
  const needOutcome = OUTCOME_REQUIRED.has(a.kind as ActivityKind);
  const submit = (form: HTMLFormElement) => {
    const v = formValues(form);
    const raw: Record<string, unknown> = { outcome: v.outcome, occurred_at: v.occurred_at };
    if (planNext) {
      raw.next = { subject: v.next_subject, kind: v.next_kind, due_on: v.next_due_on, due_time: v.next_due_time, priority: v.next_priority };
      raw.next_action_for = v.next_action_for;
    }
    run(() => completeActivity(a.id, raw), planNext ? "Done. Next follow-up planned." : "Marked as done.", () => setOpen(false));
  };
  return (
    <FormDialog title={`Complete ${a.reference}`} trigger="Mark done" triggerClass="ux-btn ux-btn--primary ux-btn--sm"
      open={open} setOpen={setOpen} onSubmit={submit} busy={busy} error={error} submitLabel="Mark done"
      intro="Recording the outcome never changes an opportunity's stage, value or outcome.">
      <Field label={needOutcome ? "Outcome" : "Outcome (optional)"} full>
        <textarea name="outcome" className="ux-input" rows={3} required={needOutcome} maxLength={4000} />
      </Field>
      <Field label="When it happened" hint="Kampala time.">
        <input type="datetime-local" name="occurred_at" className="ux-input" defaultValue={isoToKampalaLocal(new Date())} />
      </Field>
      <label className="ux-field ux-full" style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <input type="checkbox" checked={planNext} onChange={(e) => setPlanNext(e.target.checked)} />
        <span>Plan the next follow-up now (keeps the same organisation and links)</span>
      </label>
      {planNext ? (
        <>
          <Field label="Next follow-up" full><input name="next_subject" className="ux-input" required minLength={3} maxLength={200} /></Field>
          <Field label="Kind">
            <select name="next_kind" className="ux-input ux-select" defaultValue="task">
              {ACTIVITY_KINDS.filter((k) => !RECORD_ONLY.has(k)).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
          </Field>
          <Field label="Priority">
            <select name="next_priority" className="ux-input ux-select" defaultValue="normal">
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
            </select>
          </Field>
          <DueFields prefix="next_" />
          {nextOptions.length ? (
            <Field label="Also make it the next action" full hint="Optional. Nothing else on the record changes.">
              <select name="next_action_for" className="ux-input ux-select" defaultValue="">
                <option value="">No, leave the next action as it is</option>
                {nextOptions.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
              </select>
            </Field>
          ) : null}
        </>
      ) : null}
    </FormDialog>
  );
}

export function RescheduleButton({ a }: { a: ActivityLite }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const today = todayInKampala();
  return (
    <FormDialog title={`Reschedule ${a.reference}`} trigger="Reschedule" open={open} setOpen={setOpen} busy={busy} error={error}
      onSubmit={(f) => run(() => rescheduleActivity(a.id, formValues(f)), "Rescheduled.", () => setOpen(false))} submitLabel="Reschedule">
      <DueFields day={a.due_on && a.due_on >= today ? a.due_on : addDays(today, 1)} time={a.due_time?.slice(0, 5) ?? ""} />
      <Field label="Note (optional)" full><input name="note" className="ux-input" maxLength={2000} placeholder="They asked for next week" /></Field>
    </FormDialog>
  );
}

export function AssignButton({ a, people, isAdmin, currentUserId }: { a: ActivityLite; people: Person[]; isAdmin: boolean; currentUserId: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  if (!isAdmin && a.owner_id !== currentUserId) return null;
  const others = people.filter((p) => p.id !== a.owner_id);
  return (
    <FormDialog title={isAdmin ? `Reassign ${a.reference}` : `Hand over ${a.reference}`} trigger={isAdmin ? "Reassign" : "Hand over"}
      open={open} setOpen={setOpen} busy={busy} error={error} submitLabel={isAdmin ? "Reassign" : "Hand over"}
      intro={isAdmin ? "The new owner is told in their notices." : "You will no longer own this follow-up. The new owner is told in their notices."}
      onSubmit={(f) => { const v = formValues(f); run(() => assignActivity(a.id, String(v.owner_id), String(v.note ?? "")), "Owner changed.", () => setOpen(false)); }}>
      <PeopleSelect name="owner_id" people={others} label="New owner" />
      <Field label="Note (optional)" full><input name="note" className="ux-input" maxLength={2000} /></Field>
    </FormDialog>
  );
}

export function CancelButton({ a }: { a: ActivityLite }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <FormDialog title={`Cancel ${a.reference}`} trigger="Cancel follow-up" triggerClass="ux-textbtn ux-textbtn--danger" danger
      open={open} setOpen={setOpen} busy={busy} error={error} submitLabel="Cancel follow-up"
      intro="It stays on record as cancelled, with your reason. It can be reopened later."
      onSubmit={(f) => run(() => cancelActivity(a.id, formValues(f).reason), "Follow-up cancelled.", () => setOpen(false))}>
      <Field label="Reason" full><textarea name="reason" className="ux-input" rows={2} required minLength={5} maxLength={2000} /></Field>
    </FormDialog>
  );
}

export function ReopenButton({ a }: { a: ActivityLite }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <FormDialog title={`Reopen ${a.reference}`} trigger="Reopen" open={open} setOpen={setOpen} busy={busy} error={error} submitLabel="Reopen"
      intro="It becomes a planned follow-up again. The earlier outcome stays in its history."
      onSubmit={(f) => run(() => reopenActivity(a.id, formValues(f)), "Reopened.", () => setOpen(false))}>
      <DueFields />
      <Field label="Reason" full hint="At least 10 characters."><textarea name="reason" className="ux-input" rows={2} required minLength={10} maxLength={2000} /></Field>
    </FormDialog>
  );
}

export function ArchiveButton({ a }: { a: ActivityLite }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <FormDialog title={`Archive ${a.reference}`} trigger="Archive" triggerClass="ux-textbtn ux-textbtn--danger" danger
      open={open} setOpen={setOpen} busy={busy} error={error} submitLabel="Archive"
      intro="For a record entered by mistake. Activities are never deleted: it is hidden from timelines and lists, and kept with your reason."
      onSubmit={(f) => run(() => archiveActivity(a.id, formValues(f).reason), "Activity archived.", () => setOpen(false))}>
      <Field label="Reason" full><textarea name="reason" className="ux-input" rows={2} required minLength={5} maxLength={2000} /></Field>
    </FormDialog>
  );
}

export function EditDetailsButton({ a }: { a: ActivityLite }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const done = a.status === "completed";
  const submit = (form: HTMLFormElement) => {
    const v = formValues(form);
    const raw: Record<string, unknown> = { subject: v.subject, details: v.details, priority: v.priority, business: v.business };
    if (HAS_DIRECTION.has(a.kind as ActivityKind)) raw.direction = v.direction;
    if (done) { raw.outcome = v.outcome; if (v.occurred_at) raw.occurred_at = v.occurred_at; }
    run(() => updateActivity(a.id, raw), "Saved.", () => setOpen(false));
  };
  return (
    <FormDialog title={`Edit ${a.reference}`} trigger="Edit" triggerClass="ux-textbtn" open={open} setOpen={setOpen} busy={busy} error={error} onSubmit={submit}
      intro="Edits are kept in the history with the earlier values.">
      <Field label="Subject" full><input name="subject" className="ux-input" defaultValue={a.subject} required minLength={3} maxLength={200} /></Field>
      <Field label="Priority">
        <select name="priority" className="ux-input ux-select" defaultValue={a.priority}>
          {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
        </select>
      </Field>
      <Field label="Business">
        <select name="business" className="ux-input ux-select" defaultValue={a.business ?? ""}>
          <option value="">Not specific to one business</option>
          {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
        </select>
      </Field>
      {HAS_DIRECTION.has(a.kind as ActivityKind) ? (
        <Field label="Direction">
          <select name="direction" className="ux-input ux-select" defaultValue={a.direction ?? ""}>
            <option value="">Not recorded</option>
            {DIRECTIONS.map((d) => <option key={d} value={d}>{DIRECTION_LABELS[d]}</option>)}
          </select>
        </Field>
      ) : null}
      {done ? (
        <>
          <Field label="When it happened"><input type="datetime-local" name="occurred_at" className="ux-input" defaultValue={isoToKampalaLocal(a.occurred_at)} /></Field>
          <Field label="Outcome" full><textarea name="outcome" className="ux-input" rows={2} defaultValue={a.outcome ?? ""} maxLength={4000} /></Field>
        </>
      ) : null}
      <Field label="Details" full><textarea name="details" className="ux-input" rows={4} defaultValue={a.details ?? ""} maxLength={8000} /></Field>
    </FormDialog>
  );
}

export function LinksButton({ a, pickers }: { a: ActivityLite; pickers: PickerData }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const sel = (k: string) => a.links.filter((l) => l.kind === k).map((l) => l.id);
  // Keep a linked tender selectable even when the picker leaves it out, so saving never drops it silently.
  const tenders = [...(pickers.tenders ?? [])];
  for (const l of a.links) if (l.kind === "tender" && !tenders.some((t) => t.id === l.id)) tenders.push({ id: l.id, label: l.label ?? "Linked tender", organization_id: "" });
  return (
    <FormDialog title={`Linked records for ${a.reference}`} trigger="Change links" triggerClass="ux-textbtn" open={open} setOpen={setOpen}
      busy={busy} error={error} intro="Only records of the activity's organisation can be linked. Removed links stay on record in the history."
      onSubmit={(f) => run(() => setActivityLinks(a.id, formValues(f)), "Links saved.", () => setOpen(false))}>
      <LinkChecklist title="Contacts" name="contacts" options={pickers.contacts} selected={sel("contact")} />
      <LinkChecklist title="Leads" name="leads" options={pickers.leads} selected={sel("lead")} />
      <LinkChecklist title="Opportunities" name="opportunities" options={pickers.opportunities} selected={sel("opportunity")} />
      <LinkChecklist title="Tenders" name="tenders" options={tenders} selected={sel("tender")} />
      {pickers.contacts.length + pickers.leads.length + pickers.opportunities.length + tenders.length === 0
        ? <p className="ux-muted ux-full" style={{ margin: 0 }}>There is nothing else to link for this organisation.</p> : null}
    </FormDialog>
  );
}

// ── Notices ────────────────────────────────────────────────────────────────────

export function MarkNoticesReadButton({ ids, label = "Mark all read" }: { ids?: string[]; label?: string }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="ux-btn ux-btn--secondary ux-btn--sm" disabled={busy}
        onClick={() => run(() => markNoticesRead(ids ?? null), "Notices marked read.")}>{busy ? "Saving…" : label}</button>
      {error ? <span className="ux-overdue" role="alert" style={{ fontSize: 13 }}> {error}</span> : null}
    </>
  );
}

export function PreferencesForm({ value }: { value: Record<PreferenceKey, boolean> }) {
  const [v, setV] = useState(value);
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); run(() => saveNotificationPreferences(null, v), "Notification settings saved."); }}>
      <p className="ux-muted" style={{ margin: "0 0 8px", fontSize: 13 }}>In-app notices only. The portal does not send follow-up emails.</p>
      {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
      <div style={{ display: "grid", gap: 6 }}>
        {PREFERENCE_KEYS.map((k) => (
          <label key={k} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
            <input type="checkbox" checked={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked })} />
            {PREFERENCE_LABELS[k]}
          </label>
        ))}
      </div>
      <button type="submit" className="ux-btn ux-btn--secondary ux-btn--sm" style={{ marginTop: 10 }} disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
    </form>
  );
}
