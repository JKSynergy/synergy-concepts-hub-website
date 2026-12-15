"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { mergeOrganisation, setOrganisationArchived } from "@/lib/actions/organisations";
import OrganisationForm, { type OrganisationValues, type Person } from "../organisation-form";

type Target = { id: string; name: string; district: string | null };

export default function OrganisationActions({
  org,
  people,
  isAdmin,
  archived,
  merged,
  targets,
}: {
  org: OrganisationValues;
  people: Person[];
  isAdmin: boolean;
  archived: boolean;
  merged: boolean;
  targets: Target[];
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);

  async function toggleArchive() {
    const ok = await askConfirm(
      archived
        ? { title: `Restore ${org.name}?`, body: "It will appear in the active list again and can be edited.", confirmLabel: "Restore" }
        : {
            title: `Archive ${org.name}?`,
            body: "It leaves the active list and can no longer be edited. Contacts, client accounts and history are kept, and you can restore it later.",
            confirmLabel: "Archive",
            destructive: true,
          }
    );
    if (!ok) return;
    setBusy(true);
    const res = await setOrganisationArchived(org.id, !archived);
    setBusy(false);
    if (res.error) toast(res.error, "error");
    else {
      toast(archived ? "Organisation restored." : "Organisation archived.");
      router.refresh();
    }
  }

  if (merged) return null;
  return (
    <>
      {!archived ? <OrganisationForm initial={org} people={people} triggerLabel="Edit" triggerClass="ux-btn ux-btn--secondary" /> : null}
      {isAdmin && !archived ? (
        <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setMergeOpen(true)} disabled={busy}>
          Merge into…
        </button>
      ) : null}
      {isAdmin ? (
        <button type="button" className={archived ? "ux-btn ux-btn--primary" : "ux-btn ux-btn--secondary"} onClick={toggleArchive} disabled={busy}>
          {archived ? "Restore" : "Archive"}
        </button>
      ) : null}
      {mergeOpen ? <MergeDialog source={org} targets={targets} onClose={() => setMergeOpen(false)} /> : null}
    </>
  );
}

function MergeDialog({ source, targets, onClose }: { source: OrganisationValues; targets: Target[]; onClose: () => void }) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [q, setQ] = useState("");
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return targets.filter((o) => !t || o.name.toLowerCase().includes(t)).slice(0, 200);
  }, [q, targets]);
  const targetName = targets.find((t) => t.id === target)?.name ?? "";

  async function submit() {
    setError("");
    if (!target) return setError("Choose the organisation to keep.");
    if (reason.trim().length < 3) return setError("Give a reason for the merge.");
    const ok = await askConfirm({
      title: `Merge ${source.name} into ${targetName}?`,
      body: `${targetName} is kept. Contacts, Synergy business relationships and client accounts move to it, empty details are filled in from ${source.name}, and ${source.name} is archived as merged. This cannot be undone from the portal.`,
      confirmLabel: "Merge",
      destructive: true,
    });
    if (!ok) return;
    setSaving(true);
    const res = await mergeOrganisation(source.id, target, reason);
    setSaving(false);
    if (res.error) return setError(res.error);
    toast("Organisations merged.");
    onClose();
    router.push(`/admin/organisations/${target}`);
  }

  return (
    <Dialog onClose={onClose} labelledBy="merge-title" maxWidth={560}>
      <>
        <h3 id="merge-title">Merge {source.name} into another organisation</h3>
        <p className="ux-desc">Use this when the same organisation was recorded twice. Choose the record to keep.</p>
        <div style={{ marginTop: 20 }}>
          {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
          <div className="ux-formgrid">
            <label className="ux-field ux-full">
              <span>Find the organisation to keep</span>
              <input className="ux-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a name" />
            </label>
            <label className="ux-field ux-full">
              <span>Organisation to keep</span>
              <select className="ux-input ux-select" value={target} onChange={(e) => setTarget(e.target.value)} size={Math.min(8, Math.max(3, shown.length))}>
                {shown.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}{o.district ? ` (${o.district})` : ""}</option>
                ))}
              </select>
            </label>
            <label className="ux-field ux-full">
              <span>Reason</span>
              <input className="ux-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Same hotel, entered twice" />
            </label>
          </div>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={onClose}>Cancel</button>
            <button type="button" className="ux-btn ux-btn--danger" onClick={submit} disabled={saving}>
              {saving ? "Merging…" : "Merge"}
            </button>
          </div>
        </div>
      </>
    </Dialog>
  );
}
