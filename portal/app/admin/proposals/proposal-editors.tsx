"use client";

// Dialogs, buttons and the line editor for proposals. Every one calls a server action in
// lib/actions/proposals.ts, which checks the role and editing rights again before the
// database function does. Totals shown while editing are a preview; the database calculates
// and freezes the real figures when an administrator approves the version.
import { useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { createClient as createBrowserSupabase } from "@/lib/supabase/client";
import {
  approveProposal, archiveProposal, assignProposalOwner, copyPackageIntoProposal, createProposal, prepareSignedCopyUpload,
  recordProposalResponse, recordProposalSent, registerSignedCopy, restoreProposal, returnProposal, reviseProposal,
  revokeProposalAcceptance, saveProposal, saveProposalLines, signedCopyDownloadUrl, startDeliveryFromProposal, submitProposal,
  withdrawProposal, type ProposalActionResult,
} from "@/lib/actions/proposals";
import {
  BILLING_CYCLES, DECLINE_REASONS, DOC_TYPES, MAX_LINES, SENT_CHANNELS, SIGNED_BUCKET, WITHDRAW_REASONS,
} from "@/lib/proposals/vocab";
import { computeTotals, formatAmount, lineAmount } from "@/lib/proposals/totals";

type Person = { id: string; name: string };

function useAction() {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  function run(fn: () => Promise<ProposalActionResult>, ok: string, after?: (r: ProposalActionResult) => void) {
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
  const fd = new FormData(form);
  for (const k of new Set(fd.keys())) raw[k] = fd.get(k);
  return raw;
};

function EditDialog({
  title, intro, trigger, triggerClass = "ux-textbtn", children, onSubmit, busy, error, open, setOpen, submitLabel = "Save", wide, danger,
}: {
  title: string; intro?: ReactNode; trigger: ReactNode; triggerClass?: string; children?: ReactNode;
  onSubmit: (form: HTMLFormElement) => void; busy: boolean; error: string; open: boolean; setOpen: (v: boolean) => void;
  submitLabel?: string; wide?: boolean; danger?: boolean;
}) {
  const id = `dlg-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{trigger}</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy={id} maxWidth={wide ? 860 : 600}>
          <>
            <h3 id={id}>{title}</h3>
            {intro ? <div className="ux-desc">{intro}</div> : null}
            <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); onSubmit(e.currentTarget); }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              {children ? <div className="ux-formgrid">{children}</div> : null}
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className={`ux-btn ${danger ? "ux-btn--danger" : "ux-btn--primary"}`} disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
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

// ── Add (from an opportunity or tender) ────────────────────────────────────────────────────────

export function AddProposalButton({ opportunityId, tenderId, defaultCurrency, defaultValidUntil, packages, label = "Add proposal" }: {
  opportunityId?: string | null; tenderId?: string | null; defaultCurrency: string; defaultValidUntil: string;
  packages: { id: string; name: string; currency: string }[]; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  const router = useRouter();
  const [currency, setCurrency] = useState(defaultCurrency);
  const matching = packages.filter((p) => p.currency === currency);
  return (
    <EditDialog title="Add proposal or quotation" trigger={label} triggerClass="ux-textbtn ux-textbtn--strong" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel="Create draft"
      intro="A draft is created with version 1. You can add lines now or start from a service package (copied once; later package changes do not affect it)."
      onSubmit={(form) => {
        const raw = formValues(form);
        if (opportunityId) raw.opportunity_id = opportunityId;
        if (tenderId) raw.tender_id = tenderId;
        run(() => createProposal(raw), "Draft created.", (r) => { if (r.id) { setOpen(false); router.push(`/admin/proposals/${r.id}`); } });
      }}>
      <Field label="Type">
        <select name="doc_type" className="ux-input ux-select" defaultValue="quotation"><Options list={DOC_TYPES} /></select>
      </Field>
      <Field label="Currency" hint="Fixed once a version is approved.">
        <select name="currency" className="ux-input ux-select" value={currency} onChange={(e) => setCurrency(e.target.value)}>
          <option value="UGX">UGX</option><option value="USD">USD</option>
        </select>
      </Field>
      <Field label="Title" full hint="Leave blank to use the opportunity or tender title.">
        <input name="title" className="ux-input" maxLength={200} />
      </Field>
      <Field label="Valid until">
        <input name="valid_until" type="date" className="ux-input" defaultValue={defaultValidUntil} />
      </Field>
      <Field label="Start from a package" hint={matching.length ? undefined : `No active packages in ${currency}.`}>
        <select name="package_id" className="ux-input ux-select" defaultValue="">
          <option value="">No package</option>
          {matching.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
    </EditDialog>
  );
}

// ── Details (draft) ────────────────────────────────────────────────────────────────────────────

export type ProposalValues = {
  title: string; doc_type: string; currency: string; contact_id: string | null; valid_until: string | null;
  summary: string | null; scope_included: string | null; scope_excluded: string | null; deliverables: string | null;
  timeline: string | null; assumptions: string | null; payment_terms: string | null; tax_label: string | null; tax_rate: number;
};

export function DetailsEditor({ id, values, contacts, currencyLocked }: {
  id: string; values: ProposalValues; contacts: { id: string; name: string }[]; currencyLocked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  const text = (name: keyof ProposalValues, label: string, rows = 4, max = 8000) => (
    <Field label={label} full><textarea name={name} className="ux-input" rows={rows} maxLength={max} defaultValue={(values[name] as string | null) ?? ""} /></Field>
  );
  return (
    <EditDialog title="Edit proposal" trigger="Edit details" triggerClass="ux-textbtn ux-textbtn--strong" wide open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error}
      onSubmit={(form) => {
        const raw = formValues(form);
        for (const k of Object.keys(raw)) if (raw[k] === "") raw[k] = null;
        if (raw.tax_rate === null) raw.tax_rate = 0;
        if (currencyLocked) delete raw.currency;
        run(() => saveProposal(id, raw), "Proposal saved.", (r) => { if (r.success) setOpen(false); });
      }}>
      <Field label="Title" full><input name="title" className="ux-input" required minLength={3} maxLength={200} defaultValue={values.title} /></Field>
      <Field label="Type"><select name="doc_type" className="ux-input ux-select" defaultValue={values.doc_type}><Options list={DOC_TYPES} /></select></Field>
      <Field label="Currency" hint={currencyLocked ? "Fixed: an earlier version was approved." : undefined}>
        <select name="currency" className="ux-input ux-select" defaultValue={values.currency} disabled={currencyLocked}>
          <option value="UGX">UGX</option><option value="USD">USD</option>
        </select>
      </Field>
      <Field label="Addressed to">
        <select name="contact_id" className="ux-input ux-select" defaultValue={values.contact_id ?? ""}>
          <option value="">No named contact</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <Field label="Valid until"><input name="valid_until" type="date" className="ux-input" defaultValue={values.valid_until ?? ""} /></Field>
      <Field label="Tax label" hint="For example VAT 18%. Leave blank for no tax.">
        <input name="tax_label" className="ux-input" maxLength={40} defaultValue={values.tax_label ?? ""} />
      </Field>
      <Field label="Tax rate (%)">
        <input name="tax_rate" type="number" min={0} max={100} step="0.01" className="ux-input" defaultValue={values.tax_rate || ""} />
      </Field>
      {text("summary", "Summary")}
      {text("scope_included", "What is included")}
      {text("deliverables", "Deliverables")}
      {text("timeline", "Timeline", 3, 4000)}
      {text("scope_excluded", "Not included")}
      {text("assumptions", "Assumptions", 3, 4000)}
      {text("payment_terms", "Payment terms", 3, 4000)}
    </EditDialog>
  );
}

// ── Lines (draft) ──────────────────────────────────────────────────────────────────────────────

type EditLine = { key: number; section: string; description: string; detail: string; quantity: string; unit: string; unit_price: string; kind: "charge" | "discount" };
export type LineRow = { section: string | null; description: string; detail: string | null; quantity: number | string; unit: string | null; unit_price: number | string; kind: string };

export function LinesEditor({ id, lines, currency, taxRate, taxLabel }: {
  id: string; lines: LineRow[]; currency: string; taxRate: number; taxLabel: string | null;
}) {
  const { busy, error, run } = useAction();
  let next = 0;
  const toEdit = (l: LineRow): EditLine => ({
    key: next++, section: l.section ?? "", description: l.description, detail: l.detail ?? "", quantity: String(Number(l.quantity)),
    unit: l.unit ?? "", unit_price: String(Math.abs(Number(l.unit_price))), kind: l.kind === "discount" ? "discount" : "charge",
  });
  const [rows, setRows] = useState<EditLine[]>(() => lines.map(toEdit));
  const [nextKey, setNextKey] = useState(lines.length + 1);
  const [dirty, setDirty] = useState(false);
  const asInput = (r: EditLine) => ({
    section: r.section, description: r.description, detail: r.detail, unit: r.unit, kind: r.kind,
    quantity: r.quantity, unit_price: r.unit_price === "" ? "" : r.kind === "discount" ? `-${r.unit_price.replace(/^-/, "")}` : r.unit_price,
  });
  const totals = useMemo(() => computeTotals(rows.map(asInput), taxRate), [rows, taxRate]);
  const update = (key: number, patch: Partial<EditLine>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); setDirty(true); };
  const add = (kind: "charge" | "discount") => {
    setRows((rs) => [...rs, { key: nextKey, section: kind === "charge" ? rs.filter((r) => r.kind === "charge").at(-1)?.section ?? "" : "", description: "", detail: "", quantity: "1", unit: "", unit_price: "", kind }]);
    setNextKey((k) => k + 1);
    setDirty(true);
  };
  const move = (key: number, by: number) => {
    setRows((rs) => {
      const i = rs.findIndex((r) => r.key === key);
      const j = i + by;
      if (i < 0 || j < 0 || j >= rs.length) return rs;
      const copy = rs.slice();
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });
    setDirty(true);
  };
  return (
    <div>
      {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
      <div className="ux-tablewrap">
        <table className="ux-table ux-table--stack" aria-label="Proposal lines">
          <thead>
            <tr><th>Section</th><th>Description</th><th>Qty</th><th>Unit</th><th>{"Unit price"}</th><th>Amount</th><th aria-label="Actions"></th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const a = lineAmount(asInput(r));
              return (
                <tr key={r.key}>
                  <td data-label="Section">{r.kind === "discount" ? <span className="ux-muted">Discount</span> :
                    <input className="ux-input" aria-label={`Line ${i + 1} section`} maxLength={120} value={r.section} onChange={(e) => update(r.key, { section: e.target.value })} />}</td>
                  <td data-label="Description">
                    <input className="ux-input" aria-label={`Line ${i + 1} description`} maxLength={200} value={r.description} onChange={(e) => update(r.key, { description: e.target.value })} />
                    <input className="ux-input" aria-label={`Line ${i + 1} detail`} placeholder="Detail (optional)" maxLength={400} style={{ marginTop: 4 }} value={r.detail} onChange={(e) => update(r.key, { detail: e.target.value })} />
                  </td>
                  <td data-label="Qty"><input className="ux-input" inputMode="decimal" aria-label={`Line ${i + 1} quantity`} style={{ maxWidth: 80 }} value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} /></td>
                  <td data-label="Unit"><input className="ux-input" aria-label={`Line ${i + 1} unit`} maxLength={24} style={{ maxWidth: 100 }} value={r.unit} onChange={(e) => update(r.key, { unit: e.target.value })} /></td>
                  <td data-label="Unit price">
                    <input className="ux-input" inputMode="decimal" aria-label={`Line ${i + 1} ${r.kind === "discount" ? "discount amount" : "unit price"}`} style={{ maxWidth: 140 }} value={r.unit_price} onChange={(e) => update(r.key, { unit_price: e.target.value.replace(/^-/, "") })} />
                    {r.kind === "discount" ? <span className="ux-cell-sub">Taken off</span> : null}
                  </td>
                  <td data-label="Amount">{Number.isFinite(a) ? formatAmount(a, currency) : <span className="ux-overdue">Check the numbers</span>}</td>
                  <td>
                    <button type="button" className="ux-textbtn" aria-label={`Move line ${i + 1} up`} disabled={i === 0} onClick={() => move(r.key, -1)}>↑</button>{" "}
                    <button type="button" className="ux-textbtn" aria-label={`Move line ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => move(r.key, 1)}>↓</button>{" "}
                    <button type="button" className="ux-textbtn" aria-label={`Remove line ${i + 1}`} onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); setDirty(true); }}>Remove</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="ux-toolbar" style={{ marginTop: 10 }}>
        <div>
          <button type="button" className="ux-textbtn ux-textbtn--strong" disabled={rows.length >= MAX_LINES} onClick={() => add("charge")}>Add line</button>{" · "}
          <button type="button" className="ux-textbtn" disabled={rows.length >= MAX_LINES} onClick={() => add("discount")}>Add discount</button>
        </div>
        <button type="button" className="ux-btn ux-btn--primary" disabled={busy || !dirty}
          onClick={() => run(() => saveProposalLines(id, rows.map(asInput)), "Lines saved.", (r) => { if (r.success) setDirty(false); })}>
          {busy ? "Saving…" : dirty ? "Save lines" : "Saved"}
        </button>
      </div>
      <dl className="ux-dl" style={{ marginTop: 12 }} aria-label="Totals preview">
        <dt>Subtotal</dt><dd>{formatAmount(totals.subtotal, currency) || `${currency} 0`}</dd>
        {totals.discount_total ? <><dt>Discounts</dt><dd>−{formatAmount(totals.discount_total, currency)}</dd></> : null}
        {taxRate > 0 ? <><dt>{taxLabel ?? "Tax"}</dt><dd>{formatAmount(totals.tax_amount, currency) || `${currency} 0`}</dd></> : null}
        <dt><b>Total</b></dt><dd><b>{formatAmount(totals.total, currency) || `${currency} 0`}</b></dd>
      </dl>
      <p className="ux-muted" style={{ fontSize: 12 }}>A preview. The database calculates and freezes the totals when an administrator approves this version.</p>
    </div>
  );
}

export function CopyPackageButton({ id, packages }: { id: string; packages: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  if (!packages.length) return null;
  return (
    <EditDialog title="Copy lines from a package" trigger="Copy from package" open={open} setOpen={(v) => { setOpen(v); setError(""); }}
      busy={busy} error={error} submitLabel="Copy lines"
      intro="The package's lines are added to this draft once, and its scope fills empty text fields. Later changes to the package do not change this proposal."
      onSubmit={(form) => run(() => copyPackageIntoProposal(id, String(formValues(form).package_id ?? "")), "Package copied.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="Package" full>
        <select name="package_id" className="ux-input ux-select" required defaultValue="">
          <option value="" disabled>Choose a package</option>
          {packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
    </EditDialog>
  );
}

// ── Approval ───────────────────────────────────────────────────────────────────────────────────

export function SubmitButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Send for approval" trigger="Send for approval" triggerClass="ux-btn ux-btn--primary" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel="Send for approval"
      intro="An administrator checks the price and approves it. Until then the draft cannot be edited unless it is returned."
      onSubmit={(form) => run(() => submitProposal(id, formValues(form).note), "Sent for approval.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="Note for the approver (optional)" full><textarea name="note" className="ux-input" rows={3} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ReturnButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Return for changes" trigger="Return for changes" triggerClass="ux-btn ux-btn--secondary" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel="Return"
      onSubmit={(form) => run(() => returnProposal(id, formValues(form).note), "Returned to draft.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="What needs to change" full><textarea name="note" className="ux-input" rows={3} required minLength={5} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ApproveButton({ id, selfApproval, total }: { id: string; selfApproval: boolean; total: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Approve this version" trigger="Approve" triggerClass="ux-btn ux-btn--primary" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel="Approve and freeze"
      intro={<>
        <p>Approving freezes this version: its text, lines and totals ({total} before the database confirms them) can no longer change. Later changes need a new version.</p>
        {selfApproval ? <p><b>You own or created this proposal.</b> The approval is recorded and shown as self-approved.</p> : null}
      </>}
      onSubmit={(form) => run(() => approveProposal(id, formValues(form).note), "Approved.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="Approval note (optional)" full><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></Field>
    </EditDialog>
  );
}

// ── With the client ────────────────────────────────────────────────────────────────────────────

export function SentButton({ id, defaultTo }: { id: string; defaultTo: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Record that it was sent" trigger="Record as sent" triggerClass="ux-btn ux-btn--primary" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel="Record"
      intro="The portal does not send anything. Download the PDF, send it as usual, then record it here."
      onSubmit={(form) => run(() => recordProposalSent(id, formValues(form)), "Recorded as sent.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="How it was sent"><select name="channel" className="ux-input ux-select" required defaultValue=""><Options list={SENT_CHANNELS} empty="Choose" /></select></Field>
      <Field label="When (Kampala time)" hint="Leave blank for now."><input name="sent_at" type="datetime-local" className="ux-input" /></Field>
      <Field label="Sent to" full><input name="sent_to" className="ux-input" maxLength={300} defaultValue={defaultTo} /></Field>
      <Field label="Note (optional)" full><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ReviseButton({ id, version }: { id: string; version: number }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Start a new version" trigger="Revise" triggerClass="ux-btn ux-btn--secondary" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel={`Start version ${version + 1}`}
      intro={`Version ${version} stays frozen and on record. Version ${version + 1} starts as a draft copy of it and needs approval again.`}
      onSubmit={(form) => run(() => reviseProposal(id, formValues(form).note), `Version ${version + 1} started.`, (r) => { if (r.success) setOpen(false); })}>
      <Field label="Why (optional)" full><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ResponseButton({ id, version, expired }: { id: string; version: number; expired: boolean }) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState("accepted");
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Record the client's response" trigger="Record response" triggerClass="ux-btn ux-btn--secondary" open={open}
      setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error} submitLabel="Record"
      intro={<>
        <p>This records the response to version {version}. Nothing else changes automatically: you can update the opportunity afterwards.</p>
        {expired ? <p className="ux-overdue">The price on this version has expired. Accepting it needs a note.</p> : null}
      </>}
      onSubmit={(form) => run(() => recordProposalResponse(id, formValues(form)), outcome === "accepted" ? "Accepted." : "Declined.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="Response">
        <select name="outcome" className="ux-input ux-select" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="accepted">Accepted</option><option value="declined">Declined</option>
        </select>
      </Field>
      <Field label="When (Kampala time)" hint="Leave blank for now."><input name="at" type="datetime-local" className="ux-input" /></Field>
      {outcome === "accepted" ? (
        <>
          <Field label="Accepted by"><input name="accepted_by_name" className="ux-input" required minLength={2} maxLength={120} /></Field>
          <Field label="Their title"><input name="accepted_by_title" className="ux-input" maxLength={120} /></Field>
        </>
      ) : (
        <Field label="Reason"><select name="reason" className="ux-input ux-select" required defaultValue=""><Options list={DECLINE_REASONS} empty="Choose" /></select></Field>
      )}
      <Field label={expired && outcome === "accepted" ? "Note (required)" : "Note"} full>
        <textarea name="note" className="ux-input" rows={2} maxLength={2000} required={expired && outcome === "accepted"} />
      </Field>
    </EditDialog>
  );
}

export function WithdrawButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Withdraw this proposal" trigger="Withdraw" open={open} setOpen={(v) => { setOpen(v); setError(""); }}
      busy={busy} error={error} submitLabel="Withdraw" danger intro="A withdrawn proposal is closed. It stays on record."
      onSubmit={(form) => { const raw = formValues(form); run(() => withdrawProposal(id, raw.reason, raw.note), "Withdrawn.", (r) => { if (r.success) setOpen(false); }); }}>
      <Field label="Reason"><select name="reason" className="ux-input ux-select" required defaultValue=""><Options list={WITHDRAW_REASONS} empty="Choose" /></select></Field>
      <Field label="Note" full><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></Field>
    </EditDialog>
  );
}

// ── Records ────────────────────────────────────────────────────────────────────────────────────

export function OwnerEditor({ id, ownerId, people }: { id: string; ownerId: string | null; people: Person[] }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Change owner" trigger="Change" open={open} setOpen={(v) => { setOpen(v); setError(""); }} busy={busy} error={error}
      onSubmit={(form) => { const raw = formValues(form); run(() => assignProposalOwner(id, String(raw.owner_id ?? ""), raw.note), "Owner changed.", (r) => { if (r.success) setOpen(false); }); }}>
      <Field label="Owner"><select name="owner_id" className="ux-input ux-select" required defaultValue={ownerId ?? ""}>
        <option value="" disabled>Choose</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></Field>
      <Field label="Note (optional)" full><input name="note" className="ux-input" maxLength={2000} /></Field>
    </EditDialog>
  );
}

export function ArchiveButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Archive this proposal" trigger="Archive" open={open} setOpen={(v) => { setOpen(v); setError(""); }} busy={busy}
      error={error} submitLabel="Archive" intro="Archived proposals are hidden from lists and cannot be changed. Nothing is deleted, and an administrator can restore it."
      onSubmit={(form) => run(() => archiveProposal(id, formValues(form).reason), "Archived.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="Reason" full><input name="reason" className="ux-input" required minLength={5} maxLength={500} /></Field>
    </EditDialog>
  );
}

export function RestoreButton({ id }: { id: string }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="ux-btn ux-btn--secondary" disabled={busy} onClick={() => run(() => restoreProposal(id), "Restored.")}>{busy ? "Restoring…" : "Restore"}</button>
      {error ? <span className="ux-overdue" role="alert"> {error}</span> : null}
    </>
  );
}

export function RevokeButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, setError, run } = useAction();
  return (
    <EditDialog title="Revoke the acceptance" trigger="Revoke acceptance" open={open} setOpen={(v) => { setOpen(v); setError(""); }}
      busy={busy} error={error} submitLabel="Revoke" danger
      intro="Only for an acceptance recorded by mistake. The proposal goes back to Sent. This is refused once delivery records were created from it."
      onSubmit={(form) => run(() => revokeProposalAcceptance(id, formValues(form).reason), "Acceptance revoked.", (r) => { if (r.success) setOpen(false); })}>
      <Field label="Reason" full><textarea name="reason" className="ux-input" rows={2} required minLength={10} maxLength={2000} /></Field>
    </EditDialog>
  );
}

// ── Handover (administrator) ───────────────────────────────────────────────────────────────────

export function HandoverButton({ id, organisation, clients, existing, title, defaultCycle = "monthly" }: {
  id: string; organisation: string;
  clients: { id: string; name: string; linked: boolean; otherOrg: boolean }[];
  existing: { project: boolean; agreement: boolean; invoice: boolean };
  title: string; defaultCycle?: string;
}) {
  const [open, setOpen] = useState(false);
  const [client, setClient] = useState("");
  const [want, setWant] = useState({ project: false, agreement: false, invoice: false });
  const [linkNeeded, setLinkNeeded] = useState(false);
  const { busy, error, setError, run } = useAction();
  const chosen = clients.find((c) => c.id === client);
  const choosable = clients.filter((c) => !c.otherOrg);
  return (
    <EditDialog title="Hand over to delivery" trigger="Hand over to delivery" triggerClass="ux-btn ux-btn--primary" wide open={open}
      setOpen={(v) => { setOpen(v); setError(""); setLinkNeeded(false); }} busy={busy} error={error} submitLabel="Create the ticked records"
      intro={<>
        <p>Creates draft records for an <b>existing</b> client account, all or nothing. Nothing is sent, issued, activated or charged, no account is created, and the organisation&apos;s business relationships do not change.</p>
        <p>No client account yet? <Link href="/admin/clients">Add the client first</Link>, then come back.</p>
      </>}
      onSubmit={(form) => run(() => startDeliveryFromProposal(id, client, formValues(form)), "Delivery records created.", (r) => {
        if (r.linkNeeded) setLinkNeeded(true);
        if (r.success) setOpen(false);
      })}>
      <Field label="Client account" full hint={choosable.length ? undefined : "No client accounts are available."}>
        <select className="ux-input ux-select" required value={client} onChange={(e) => { setClient(e.target.value); setLinkNeeded(false); }}>
          <option value="" disabled>Choose an existing client account</option>
          {choosable.map((c) => <option key={c.id} value={c.id}>{c.name}{c.linked ? ` (${organisation})` : " (not linked yet)"}</option>)}
        </select>
      </Field>
      {chosen && !chosen.linked ? (
        <label className="ux-field ux-full">
          <span><input type="checkbox" name="link_organization" defaultChecked={linkNeeded} /> Link this account to {organisation}</span>
          <small className="ux-muted">Required: the records must belong to the proposal&apos;s organisation. No contact is created.</small>
        </label>
      ) : null}
      <fieldset className="ux-field ux-full">
        <legend>What to create (nothing is ticked by default)</legend>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name="create_project" disabled={existing.project} checked={want.project}
          onChange={(e) => setWant({ ...want, project: e.target.checked })} /> Draft project (status Quoted){existing.project ? " · already created" : ""}</label>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name="create_invoice" disabled={existing.invoice} checked={want.invoice}
          onChange={(e) => setWant({ ...want, invoice: e.target.checked })} /> Draft invoice with the accepted lines (needs the project){existing.invoice ? " · already created" : ""}</label>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name="create_agreement" disabled={existing.agreement} checked={want.agreement}
          onChange={(e) => setWant({ ...want, agreement: e.target.checked })} /> Draft service agreement (recurring work){existing.agreement ? " · already created" : ""}</label>
      </fieldset>
      {want.project ? (
        <>
          <Field label="Project title" full><input name="project_title" className="ux-input" maxLength={200} defaultValue={title} /></Field>
          <Field label="Start date"><input name="project_start_date" type="date" className="ux-input" /></Field>
          <Field label="Target date"><input name="project_target_date" type="date" className="ux-input" /></Field>
        </>
      ) : null}
      {want.invoice ? <Field label="Invoice due date"><input name="invoice_due_date" type="date" className="ux-input" /></Field> : null}
      {want.agreement ? (
        <>
          <Field label="Agreement name" full><input name="agreement_name" className="ux-input" maxLength={200} defaultValue={title} /></Field>
          <Field label="Start date"><input name="agreement_start_date" type="date" className="ux-input" required /></Field>
          <Field label="Billing cycle"><select name="billing_cycle" className="ux-input ux-select" defaultValue={defaultCycle}><Options list={BILLING_CYCLES} /></select></Field>
        </>
      ) : null}
    </EditDialog>
  );
}

// ── Signed acceptance copy ─────────────────────────────────────────────────────────────────────

export function SignedCopyUpload({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const { toast } = useFeedback();
  async function submit() {
    if (!file) return setError("Choose the signed PDF.");
    setBusy(true); setError("");
    const prep = await prepareSignedCopyUpload(id, { name: file.name, size: file.size, type: file.type });
    if (!prep.upload) { setBusy(false); return setError(prep.error ?? "The upload could not be prepared."); }
    const { error: upErr } = await createBrowserSupabase().storage.from(SIGNED_BUCKET)
      .uploadToSignedUrl(prep.upload.path, prep.upload.token, file, { contentType: "application/pdf" });
    if (upErr) { setBusy(false); return setError("The upload failed. Check the file and try again."); }
    const reg = await registerSignedCopy(id, { path: prep.upload.path, name: file.name });
    setBusy(false);
    if (reg.error) return setError(reg.error);
    toast("Signed copy added.");
    setOpen(false);
    setFile(null);
    router.refresh();
  }
  return (
    <EditDialog title="Add the signed acceptance" trigger="Add signed copy" open={open} setOpen={(v) => { setOpen(v); setError(""); }}
      busy={busy} error={error} submitLabel="Upload"
      intro="A PDF of up to 10 MB. It is checked to be a PDF, stored privately, and cannot be replaced once recorded. Files are not virus-scanned."
      onSubmit={() => void submit()}>
      <Field label="Signed PDF" full><input type="file" accept="application/pdf,.pdf" className="ux-input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
    </EditDialog>
  );
}

export function SignedCopyDownload({ id, label = "Download signed copy" }: { id: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button type="button" className="ux-textbtn" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        const r = await signedCopyDownloadUrl(id);
        setBusy(false);
        if (r.url) window.location.assign(r.url); else setError(r.error ?? "The document could not be opened.");
      }}>{busy ? "Opening…" : label}</button>
      {error ? <span className="ux-overdue" style={{ fontSize: 12 }}> {error}</span> : null}
    </>
  );
}
