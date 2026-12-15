"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { convertLeadToOpportunities, previewConversion, type ConversionPreview, type PipelineActionResult } from "@/lib/actions/pipeline";
import { businessLabel } from "@/lib/business-units";
import { CURRENCIES } from "@/lib/pipeline/stages";

type Person = { id: string; name: string };
type Row = ConversionPreview["rows"][number] & { selected: boolean; estimate: string; curr: string };

const PROBLEMS: Record<string, string> = {
  not_qualified: "the lead is not qualified",
  archived: "the lead is archived",
  no_organization: "the lead has no organisation",
  no_business: "no Synergy business is chosen",
};

/**
 * Create opportunities from a qualified lead: check eligibility, choose businesses,
 * review and adjust the prefilled details, confirm, then link to what was created.
 * Nothing is created until Confirm; a repeat or a colleague's earlier conversion
 * creates nothing and refreshes the list.
 */
/**
 * Stays mounted after the last business is converted (showTrigger turns false when the
 * page refreshes), so the result list with links to the new opportunities stays open.
 */
export default function ConvertDialog({ leadId, people, showTrigger = true }: { leadId: string; people: Person[]; showTrigger?: boolean }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [loading, startLoad] = useTransition();
  const [busy, startSave] = useTransition();
  const [preview, setPreview] = useState<ConversionPreview | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<PipelineActionResult["created"] | null>(null);

  function load() {
    setError("");
    startLoad(async () => {
      const r = await previewConversion(leadId);
      if (r.error || !r.preview) {
        setError(r.error ?? "The lead could not be checked.");
        return;
      }
      setPreview(r.preview);
      setRows(r.preview.rows.map((x) => ({
        ...x,
        selected: !x.existing_id,
        estimate: x.estimated_value === null ? "" : String(x.estimated_value),
        curr: x.currency ?? "UGX",
      })));
    });
  }

  function openDialog() {
    setOpen(true);
    setCreated(null);
    load();
  }

  const set = (business: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.business === business ? { ...r, ...patch } : r)));

  const chosen = rows.filter((r) => r.selected && !r.existing_id);
  const several = chosen.length > 1;

  function confirmCreate() {
    setError("");
    startSave(async () => {
      const r = await convertLeadToOpportunities(leadId, chosen.map((x) => ({
        business: x.business, title: x.title, description: x.description, contact_id: x.contact_id, owner_id: x.owner_id,
        estimated_value: x.estimate.trim() || null, currency: x.estimate.trim() ? x.curr : null,
        expected_close_on: x.expected_close_on, next_action: x.next_action, next_action_on: x.next_action_on,
      })));
      if (r.error) {
        setError(r.error);
        if (r.existing?.length) load();
        return;
      }
      setCreated(r.created ?? []);
      toast(`${r.created?.length ?? 0} ${(r.created?.length ?? 0) === 1 ? "opportunity" : "opportunities"} created.`);
      router.refresh();
    });
  }

  const eligible = preview?.eligible ?? false;
  const remaining = rows.filter((r) => !r.existing_id).length;

  return (
    <>
      {showTrigger ? <button type="button" className="ux-btn ux-btn--primary" onClick={openDialog}>Create opportunities</button> : null}
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy="dlg-convert" maxWidth={820}>
          <>
            <h3 id="dlg-convert">Create opportunities</h3>
            <div className="ux-desc">
              One opportunity per Synergy business, each with its own owner, stage and value. Details are copied from the lead; change
              anything below before confirming. Nothing is sent to anyone, and no account, project, booking or invoice is created.
            </div>

            {error ? <div className="ux-notice ux-notice--error" role="alert" style={{ marginTop: 16 }}>{error}</div> : null}
            {loading && !preview ? <p className="ux-muted" style={{ marginTop: 16 }}>Checking the lead…</p> : null}

            {created ? (
              <div style={{ marginTop: 16 }}>
                <div className="ux-notice ux-notice--ok">Created:</div>
                {created.map((c) => (
                  <div key={c.id} className="ux-row ux-row--plain">
                    <span className="ux-row-main"><Link href={`/admin/pipeline/${c.id}`}>{c.reference}</Link><small>{businessLabel(c.business)}</small></span>
                  </div>
                ))}
                <div className="ux-dialog-actions">
                  <Link href="/admin/pipeline" className="ux-btn ux-btn--secondary">Sales pipeline</Link>
                  <button type="button" className="ux-btn ux-btn--primary" onClick={() => setOpen(false)}>Done</button>
                </div>
              </div>
            ) : preview && !eligible ? (
              <div className="ux-notice" style={{ marginTop: 16 }}>
                Opportunities cannot be created yet: {preview.problems.map((p) => PROBLEMS[p] ?? p).join("; ")}.
              </div>
            ) : preview ? (
              <div style={{ marginTop: 16 }}>
                {remaining === 0 ? (
                  <div className="ux-notice">Every business on this lead already has an opportunity. To pursue another business, add it to the lead first.</div>
                ) : null}
                {several ? (
                  <div className="ux-notice" role="note">
                    The lead's budget is not divided between businesses: values start as not yet known unless you enter an estimate for a business.
                  </div>
                ) : null}
                {rows.map((r) => (
                  <fieldset key={r.business} className="ux-convert-row" disabled={Boolean(r.existing_id) || busy}>
                    <legend>
                      <label style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                        <input type="checkbox" checked={r.selected && !r.existing_id} disabled={Boolean(r.existing_id)}
                          onChange={(e) => set(r.business, { selected: e.target.checked })} />
                        <b>{r.business_name}</b>{r.is_primary ? <span className="ux-muted"> · primary</span> : null}
                      </label>
                      {r.existing_id ? (
                        <span className="ux-muted"> · already opened as <Link href={`/admin/pipeline/${r.existing_id}`}>{r.existing_reference}</Link></span>
                      ) : null}
                    </legend>
                    {r.selected && !r.existing_id ? (
                      <div className="ux-formgrid">
                        <label className="ux-field ux-full">
                          <span>Title</span>
                          <input className="ux-input" value={r.title} maxLength={160} required onChange={(e) => set(r.business, { title: e.target.value })} />
                        </label>
                        <label className="ux-field ux-full">
                          <span>What they need from {r.business_name}</span>
                          <textarea className="ux-input" rows={3} maxLength={4000} value={r.description ?? ""}
                            onChange={(e) => set(r.business, { description: e.target.value })} />
                        </label>
                        <label className="ux-field">
                          <span>Owner</span>
                          <select className="ux-input ux-select" value={r.owner_id ?? ""} onChange={(e) => set(r.business, { owner_id: e.target.value || null })}>
                            <option value="">Not assigned</option>
                            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                          </select>
                        </label>
                        <label className="ux-field">
                          <span>Expected close</span>
                          <input className="ux-input" type="date" value={r.expected_close_on ?? ""}
                            onChange={(e) => set(r.business, { expected_close_on: e.target.value || null })} />
                        </label>
                        <label className="ux-field">
                          <span>Estimate (optional)</span>
                          <input className="ux-input" inputMode="decimal" value={r.estimate} placeholder="Not yet known"
                            onChange={(e) => set(r.business, { estimate: e.target.value })} />
                        </label>
                        <label className="ux-field">
                          <span>Currency</span>
                          <select className="ux-input ux-select" value={r.curr} onChange={(e) => set(r.business, { curr: e.target.value })}>
                            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                          </select>
                        </label>
                        <label className="ux-field">
                          <span>Next action</span>
                          <input className="ux-input" value={r.next_action ?? ""} maxLength={300}
                            onChange={(e) => set(r.business, { next_action: e.target.value || null })} />
                        </label>
                        <label className="ux-field">
                          <span>Next action date</span>
                          <input className="ux-input" type="date" value={r.next_action_on ?? ""}
                            onChange={(e) => set(r.business, { next_action_on: e.target.value || null })} />
                        </label>
                      </div>
                    ) : null}
                  </fieldset>
                ))}
                <div className="ux-dialog-actions">
                  <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                  <button type="button" className="ux-btn ux-btn--primary" disabled={busy || chosen.length === 0} onClick={confirmCreate}>
                    {busy ? "Creating…" : chosen.length === 0 ? "Choose a business" : `Confirm and create ${chosen.length}`}
                  </button>
                </div>
              </div>
            ) : null}
          </>
        </Dialog>
      )}
    </>
  );
}
