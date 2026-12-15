"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { saveOrganisation, type DuplicateCandidate } from "@/lib/actions/organisations";
import {
  DUPLICATE_REASONS, LEAD_SOURCES, LIFECYCLES, ORG_KINDS, RESEARCH_STATUSES, SECTORS, labelOf,
} from "@/lib/organisations/vocab";
import { SOCIAL_KEYS, SOCIAL_LABELS } from "@/lib/organisations/validate";

export type OrganisationValues = {
  id: string;
  kind: string;
  name: string;
  sector: string | null;
  sub_sector: string | null;
  org_type: string | null;
  district: string | null;
  address: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  website: string | null;
  social_links: Record<string, string> | null;
  public_phone: string | null;
  public_email: string | null;
  description: string | null;
  potential_needs: string | null;
  lead_source: string | null;
  research_status: string;
  lifecycle: string;
  owner_id: string | null;
};

export type Person = { id: string; name: string };

function formToObject(form: HTMLFormElement): Record<string, unknown> {
  const fd = new FormData(form);
  const out: Record<string, unknown> = {};
  const social: Record<string, string> = {};
  for (const [k, v] of fd.entries()) {
    if (typeof v !== "string") continue;
    if (k.startsWith("social_")) social[k.slice(7)] = v;
    else out[k] = v;
  }
  out.social_links = social;
  return out;
}

export function DuplicateReview({
  duplicates,
  onBack,
  onConfirm,
  saving,
  confirmLabel,
}: {
  duplicates: DuplicateCandidate[];
  onBack: () => void;
  onConfirm: () => void;
  saving: boolean;
  confirmLabel: string;
}) {
  return (
    <div style={{ marginTop: 20 }}>
      <div className="ux-notice" role="alert">
        <b>This may already be in the system.</b> Check these organisations first. If one of them is the same
        organisation, open it instead of creating another record.
      </div>
      <div className="ux-dupes">
        {duplicates.map((d) => (
          <Link key={d.id} href={`/admin/organisations/${d.id}`} className="ux-row ux-row--plain">
            <span className="ux-row-main">
              {d.name}
              <small>
                {d.reasons.map((r) => DUPLICATE_REASONS[r] ?? r).join(" · ")}
                {d.district ? ` · ${d.district}` : ""}
              </small>
            </span>
            <span className="ux-row-end">{labelOf(LIFECYCLES, d.lifecycle)}</span>
          </Link>
        ))}
      </div>
      <div className="ux-dialog-actions">
        <button type="button" className="ux-btn ux-btn--secondary" onClick={onBack} disabled={saving}>
          Back to the form
        </button>
        <button type="button" className="ux-btn ux-btn--primary" onClick={onConfirm} disabled={saving}>
          {saving ? "Saving…" : confirmLabel}
        </button>
      </div>
    </div>
  );
}

export default function OrganisationForm({
  initial,
  people,
  triggerLabel,
  triggerClass = "ux-btn ux-btn--primary",
  defaults,
  onCreated,
}: {
  initial?: OrganisationValues;
  people: Person[];
  triggerLabel: string;
  triggerClass?: string;
  /** Starting values for a new organisation (e.g. from a website enquiry). */
  defaults?: Partial<OrganisationValues>;
  /** Called with the new id instead of opening the organisation's page. */
  onCreated?: (id: string) => void | Promise<void>;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dupes, setDupes] = useState<DuplicateCandidate[] | null>(null);
  const [pending, setPending] = useState<Record<string, unknown> | null>(null);
  const editing = Boolean(initial);
  const v = (initial ?? defaults) as OrganisationValues | undefined;

  function close() {
    setOpen(false);
    setError("");
    setDupes(null);
    setPending(null);
  }

  async function submit(payload: Record<string, unknown>, confirm: boolean) {
    setSaving(true);
    setError("");
    const res = await saveOrganisation(initial?.id ?? null, payload, confirm);
    setSaving(false);
    if (res.duplicates) {
      setPending(payload);
      setDupes(res.duplicates);
      return;
    }
    if (res.error) {
      setDupes(null);
      setError(res.error);
      return;
    }
    toast(editing ? "Organisation saved." : "Organisation created.");
    close();
    if (!editing && res.id && onCreated) await onCreated(res.id);
    else if (!editing && res.id) router.push(`/admin/organisations/${res.id}`);
    else router.refresh();
  }

  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>
        {triggerLabel}
      </button>
      {open && (
        <Dialog onClose={close} labelledBy="org-form-title" maxWidth={760}>
          <>
            <h3 id="org-form-title">{editing ? "Edit organisation" : "Add an organisation"}</h3>
            <p className="ux-desc">
              A prospect or client. This does not create a portal account or contact anyone.
            </p>
            {dupes ? (
              <DuplicateReview
                duplicates={dupes}
                saving={saving}
                onBack={() => setDupes(null)}
                onConfirm={() => pending && submit(pending, true)}
                confirmLabel={editing ? "Save anyway" : "Create a separate organisation"}
              />
            ) : null}
            <form
              style={{ marginTop: 20, display: dupes ? "none" : undefined }}
              onSubmit={(e) => {
                e.preventDefault();
                submit(formToObject(e.currentTarget), false);
              }}
            >
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <div className="ux-formgrid">
                <p className="ux-formsec">Who they are</p>
                <label className="ux-field ux-full">
                  <span>Name</span>
                  <input className="ux-input" name="name" required minLength={2} maxLength={200} defaultValue={v?.name ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Type</span>
                  <select className="ux-input ux-select" name="kind" defaultValue={v?.kind ?? "organisation"}>
                    {ORG_KINDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Sector</span>
                  <select className="ux-input ux-select" name="sector" defaultValue={v?.sector ?? ""}>
                    <option value="">Not set</option>
                    {SECTORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Sub-sector</span>
                  <input className="ux-input" name="sub_sector" maxLength={120} placeholder="e.g. Boutique hotel" defaultValue={v?.sub_sector ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Organisation type</span>
                  <input className="ux-input" name="org_type" maxLength={120} placeholder="e.g. Private university" defaultValue={v?.org_type ?? ""} />
                </label>

                <p className="ux-formsec">Relationship</p>
                <label className="ux-field">
                  <span>Relationship status</span>
                  <select className="ux-input ux-select" name="lifecycle" defaultValue={v?.lifecycle ?? "prospect"}>
                    {LIFECYCLES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Research status</span>
                  <select className="ux-input ux-select" name="research_status" defaultValue={v?.research_status ?? "unresearched"}>
                    {RESEARCH_STATUSES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Lead source</span>
                  <select className="ux-input ux-select" name="lead_source" defaultValue={v?.lead_source ?? ""}>
                    <option value="">Not set</option>
                    {LEAD_SOURCES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label className="ux-field">
                  <span>Owner at Synergy</span>
                  <select className="ux-input ux-select" name="owner_id" defaultValue={v?.owner_id ?? ""}>
                    <option value="">Nobody yet</option>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>

                <p className="ux-formsec">Public contact details and location</p>
                <label className="ux-field ux-full">
                  <span>Website</span>
                  <input className="ux-input" name="website" maxLength={300} placeholder="serena.co.ug" defaultValue={v?.website ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Public phone</span>
                  <input className="ux-input" name="public_phone" type="tel" maxLength={40} defaultValue={v?.public_phone ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Public email</span>
                  <input className="ux-input" name="public_email" type="email" maxLength={254} defaultValue={v?.public_email ?? ""} />
                </label>
                <label className="ux-field">
                  <span>District</span>
                  <input className="ux-input" name="district" maxLength={80} list="org-districts" placeholder="Kampala or Wakiso" defaultValue={v?.district ?? ""} />
                  <datalist id="org-districts">
                    <option value="Kampala" />
                    <option value="Wakiso" />
                    <option value="Mukono" />
                    <option value="Entebbe" />
                  </datalist>
                </label>
                <label className="ux-field">
                  <span>Address</span>
                  <input className="ux-input" name="address" maxLength={500} defaultValue={v?.address ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Latitude (optional)</span>
                  <input className="ux-input" name="latitude" inputMode="decimal" defaultValue={v?.latitude ?? ""} />
                </label>
                <label className="ux-field">
                  <span>Longitude (optional)</span>
                  <input className="ux-input" name="longitude" inputMode="decimal" defaultValue={v?.longitude ?? ""} />
                </label>

                <p className="ux-formsec">Social media</p>
                {SOCIAL_KEYS.map((k) => (
                  <label key={k} className="ux-field">
                    <span>{SOCIAL_LABELS[k]}</span>
                    <input className="ux-input" name={`social_${k}`} maxLength={300} defaultValue={v?.social_links?.[k] ?? ""} />
                  </label>
                ))}

                <p className="ux-formsec">What we know</p>
                <label className="ux-field ux-full">
                  <span>Description</span>
                  <textarea className="ux-input" name="description" rows={3} maxLength={4000} defaultValue={v?.description ?? ""} />
                </label>
                <label className="ux-field ux-full">
                  <span>Potential needs</span>
                  <textarea
                    className="ux-input" name="potential_needs" rows={3} maxLength={4000}
                    placeholder="What Synergy could do for them, and the evidence for it"
                    defaultValue={v?.potential_needs ?? ""}
                  />
                </label>
              </div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={close}>Cancel</button>
                <button type="submit" className="ux-btn ux-btn--primary" disabled={saving}>
                  {saving ? "Saving…" : editing ? "Save changes" : "Add organisation"}
                </button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </>
  );
}
