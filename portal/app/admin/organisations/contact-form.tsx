"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { saveContact } from "@/lib/actions/organisations";
import { CHANNELS, CONSENT_BASES, CONTACT_ROLES } from "@/lib/organisations/vocab";

export type ContactValues = {
  id: string;
  organization_id: string;
  full_name: string;
  job_title: string | null;
  department: string | null;
  phone: string | null;
  email: string | null;
  contact_role: string;
  preferred_channel: string | null;
  notes: string | null;
  source: string | null;
  consent_basis: string | null;
};

/**
 * Add or edit a contact. Pass orgId to fix the organisation (organisation page),
 * or organisations to let the person choose one (Contacts page).
 */
export default function ContactForm({
  initial,
  orgId,
  organisations,
  triggerLabel,
  triggerClass = "ux-btn ux-btn--secondary",
}: {
  initial?: ContactValues;
  orgId?: string;
  organisations?: { id: string; name: string }[];
  triggerLabel: string;
  triggerClass?: string;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState("");
  const v = initial;
  const fixedOrg = v?.organization_id ?? orgId ?? null;

  async function submit(form: HTMLFormElement) {
    const fd = new FormData(form);
    const raw: Record<string, unknown> = {};
    for (const [k, val] of fd.entries()) if (typeof val === "string") raw[k] = val;
    const org = fixedOrg ?? String(raw.organization_id ?? "");
    setError("");
    // Inside a transition, the page revalidated by the action is applied together with the result.
    startSaving(async () => {
      const res = await saveContact(v?.id ?? null, org, raw);
      if (res.error) {
        setError(res.error);
        return;
      }
      toast(v ? "Contact saved." : "Contact added.");
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>
        {triggerLabel}
      </button>
      {open && (
        <Dialog onClose={() => { setOpen(false); setError(""); }} labelledBy="contact-form-title" maxWidth={640}>
          <>
            <h3 id="contact-form-title">{v ? "Edit contact" : "Add a contact"}</h3>
            <p className="ux-desc">
              A person at the organisation. Record business contact details only, and say where they came from.
              This does not give them a portal account.
            </p>
            <form
              style={{ marginTop: 20 }}
              onSubmit={(e) => {
                e.preventDefault();
                submit(e.currentTarget);
              }}
            >
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <div className="ux-formgrid">
                {!fixedOrg && organisations ? (
                  <label className="ux-field ux-full">
                    <span>Organisation</span>
                    <select className="ux-input ux-select" name="organization_id" required defaultValue="">
                      <option value="" disabled>Choose an organisation</option>
                      {organisations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </label>
                ) : null}
                <label className="ux-field ux-full">
                  <span>Full name</span>
                  <input className="ux-input" name="full_name" required minLength={2} maxLength={160} defaultValue={v?.full_name ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Job title</span>
                  <input className="ux-input" name="job_title" maxLength={120} defaultValue={v?.job_title ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Department</span>
                  <input className="ux-input" name="department" maxLength={120} defaultValue={v?.department ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Phone</span>
                  <input className="ux-input" name="phone" type="tel" maxLength={40} defaultValue={v?.phone ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Email</span>
                  <input className="ux-input" name="email" type="email" maxLength={254} defaultValue={v?.email ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Role in decisions</span>
                  <select className="ux-input ux-select" name="contact_role" defaultValue={v?.contact_role ?? "other"}>
                    {CONTACT_ROLES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Preferred channel</span>
                  <select className="ux-input ux-select" name="preferred_channel" defaultValue={v?.preferred_channel ?? ""}>
                    <option value="">Not known</option>
                    {CHANNELS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Where the details came from</span>
                  <select className="ux-input ux-select" name="consent_basis" defaultValue={v?.consent_basis ?? ""}>
                    <option value="">Not recorded</option>
                    {CONSENT_BASES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Source (optional)</span>
                  <input className="ux-input" name="source" maxLength={200} placeholder="e.g. Hotel website, staff page" defaultValue={v?.source ?? ""} />
                </label>
                <label className="ux-field ux-full">
                  <span>Notes</span>
                  <textarea className="ux-input" name="notes" rows={3} maxLength={4000} defaultValue={v?.notes ?? ""} />
                </label>
              </div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className="ux-btn ux-btn--primary" disabled={saving}>
                  {saving ? "Saving…" : v ? "Save contact" : "Add contact"}
                </button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </>
  );
}
