"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { saveSalesLead, type OpenLead } from "@/lib/actions/sales-leads";
import { businessLabel } from "@/lib/business-units";
import { INFO_ORIGINS, LEAD_SOURCES, LEAD_STATUSES, labelOf } from "@/lib/sales-leads/vocab";
import BusinessPicker, { type PickedBusiness } from "./business-picker";

type Person = { id: string; name: string };

/**
 * Record a lead by hand (referral, outreach, tender, research...). Website
 * enquiries start from the Enquiries page instead. Only the description and
 * the source are required; everything else can be added later.
 */
export default function NewLeadForm({
  people,
  organisations,
  fixedOrg,
  currentUserId,
  triggerLabel = "New lead",
  triggerClass = "ux-btn ux-btn--primary",
}: {
  people: Person[];
  organisations?: { id: string; name: string }[];
  fixedOrg?: { id: string; name: string };
  currentUserId?: string;
  triggerLabel?: string;
  triggerClass?: string;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState("");
  const [businesses, setBusinesses] = useState<PickedBusiness[]>([]);
  const [dupes, setDupes] = useState<OpenLead[] | null>(null);
  const [pending, setPending] = useState<Record<string, unknown> | null>(null);

  function close() {
    setOpen(false);
    setError("");
    setDupes(null);
    setPending(null);
    setBusinesses([]);
  }

  function send(payload: Record<string, unknown>, confirm: boolean) {
    setError("");
    startSaving(async () => {
      const res = await saveSalesLead(null, payload, confirm);
      if (res.duplicates) {
        setPending(payload);
        setDupes(res.duplicates);
        return;
      }
      if (res.error || !res.id) {
        setDupes(null);
        setError(res.error ?? "The lead could not be saved.");
        return;
      }
      toast("Lead recorded.");
      close();
      router.push(`/admin/qualification/${res.id}`);
    });
  }

  function submit(form: HTMLFormElement) {
    const fd = new FormData(form);
    const raw: Record<string, unknown> = {};
    for (const [k, val] of fd.entries()) if (typeof val === "string" && k !== "primary-business") raw[k] = val;
    if (fixedOrg) raw.organization_id = fixedOrg.id;
    raw.businesses = businesses;
    send(raw, false);
  }

  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{triggerLabel}</button>
      {open && (
        <Dialog onClose={close} labelledBy="new-lead-title" maxWidth={720}>
          <>
            <h3 id="new-lead-title">Record a lead</h3>
            <p className="ux-desc">
              A prospect who may need Synergy&apos;s services. Only the description and source are needed now; record
              what you don&apos;t know yet as unknown. This does not contact anyone or create a portal account.
            </p>

            {dupes && pending ? (
              <div style={{ marginTop: 20 }}>
                <div className="ux-notice" role="alert">
                  <b>This organisation already has an open lead.</b> If it is the same need, open the existing lead instead.
                </div>
                <div className="ux-dupes">
                  {dupes.map((d) => (
                    <Link key={d.id} href={`/admin/qualification/${d.id}`} className="ux-row ux-row--plain">
                      <span className="ux-row-main">
                        {d.reference} · {d.title}
                        <small>{d.businesses.map(businessLabel).join(", ") || "No business chosen yet"}</small>
                      </span>
                      <span className="ux-row-end ux-muted">{labelOf(LEAD_STATUSES, d.status)}</span>
                    </Link>
                  ))}
                </div>
                <div className="ux-dialog-actions">
                  <button type="button" className="ux-btn ux-btn--secondary" onClick={() => { setDupes(null); }}>Back to the form</button>
                  <button type="button" className="ux-btn ux-btn--primary" disabled={saving} onClick={() => send(pending, true)}>
                    {saving ? "Saving…" : "Record a separate lead"}
                  </button>
                </div>
              </div>
            ) : (
              <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); submit(e.currentTarget); }}>
                {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
                <div className="ux-formgrid">
                  <label className="ux-field ux-full">
                    <span>What they may need</span>
                    <input className="ux-input" name="title" required minLength={3} maxLength={160} placeholder="e.g. Launch video for the reopened hotel" defaultValue={pending?.title as string ?? ""} />
                  </label>
                  <label className="ux-field">
                    <span>Source</span>
                    <select className="ux-input ux-select" name="source" required defaultValue={(pending?.source as string) ?? ""}>
                      <option value="" disabled>Where it came from</option>
                      {LEAD_SOURCES.filter((s) => s.value !== "website_enquiry").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                  <label className="ux-field">
                    <span>Source details (optional)</span>
                    <input className="ux-input" name="source_detail" maxLength={300} placeholder="Who referred them, tender number…" defaultValue={(pending?.source_detail as string) ?? ""} />
                  </label>
                  {fixedOrg ? (
                    <div className="ux-field ux-full"><span>Organisation</span>{fixedOrg.name}</div>
                  ) : (
                    <label className="ux-field ux-full">
                      <span>Organisation (optional)</span>
                      <select className="ux-input ux-select" name="organization_id" defaultValue={(pending?.organization_id as string) ?? ""}>
                        <option value="">Not linked yet</option>
                        {(organisations ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                      </select>
                    </label>
                  )}
                  <p className="ux-formsec">Synergy businesses</p>
                  <div className="ux-full"><BusinessPicker value={businesses} onChange={setBusinesses} /></div>
                  <p className="ux-formsec">Next step</p>
                  <label className="ux-field">
                    <span>Owner</span>
                    <select className="ux-input ux-select" name="owner_id" defaultValue={(pending?.owner_id as string) ?? currentUserId ?? ""}>
                      <option value="">Not assigned</option>
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label className="ux-field">
                    <span>Next action date</span>
                    <input className="ux-input" type="date" name="next_action_on" defaultValue={(pending?.next_action_on as string) ?? ""} />
                  </label>
                  <label className="ux-field ux-full">
                    <span>Next action</span>
                    <input className="ux-input" name="next_action" maxLength={300} placeholder="e.g. Call the marketing manager" defaultValue={(pending?.next_action as string) ?? ""} />
                  </label>
                  <label className="ux-field ux-full">
                    <span>Their needs (optional)</span>
                    <textarea className="ux-input" name="needs" rows={3} maxLength={4000} defaultValue={(pending?.needs as string) ?? ""} />
                  </label>
                  <label className="ux-field ux-full">
                    <span>Where the information came from</span>
                    <select className="ux-input ux-select" name="info_origin" defaultValue={(pending?.info_origin as string) ?? "staff"}>
                      {INFO_ORIGINS.filter((o) => o.value !== "enquiry_form").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                </div>
                <div className="ux-dialog-actions">
                  <button type="button" className="ux-btn ux-btn--secondary" onClick={close}>Cancel</button>
                  <button type="submit" className="ux-btn ux-btn--primary" disabled={saving}>{saving ? "Saving…" : "Record lead"}</button>
                </div>
              </form>
            )}
          </>
        </Dialog>
      )}
    </>
  );
}
