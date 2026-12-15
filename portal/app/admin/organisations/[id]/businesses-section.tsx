"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { EmptyState, StatusMark } from "@/components/ux/primitives";
import { removeOrganisationBusiness, setOrganisationBusiness } from "@/lib/actions/organisations";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import { RELATIONSHIP_STATUSES, RELATIONSHIP_TONE, labelOf } from "@/lib/organisations/vocab";

export type BusinessRow = { code: string; status: string; owner_id: string | null; notes: string | null };

export default function BusinessesSection({
  orgId,
  rows,
  people,
  canEdit,
  isAdmin,
}: {
  orgId: string;
  rows: BusinessRow[];
  people: { id: string; name: string }[];
  canEdit: boolean;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [editing, setEditing] = useState<BusinessRow | "new" | null>(null);
  const ownerName = new Map(people.map((p) => [p.id, p.name]));
  const unused = BUSINESS_UNITS.filter((b) => !rows.some((r) => r.code === b.code));

  async function remove(code: string) {
    const ok = await askConfirm({
      title: `Remove the ${businessLabel(code)} relationship?`,
      body: "The change is recorded in the audit log. Use the status Not a fit instead if you want to keep a record.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    const res = await removeOrganisationBusiness(orgId, code);
    if (res.error) toast(res.error, "error");
    else {
      toast("Relationship removed.");
      router.refresh();
    }
  }

  return (
    <>
      {rows.length === 0 ? (
        <EmptyState title="Not linked to a Synergy business yet" action={canEdit && unused.length ? (
          <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setEditing("new")}>Add a business</button>
        ) : undefined}>
          Record which Synergy businesses this organisation is a prospect or client of.
        </EmptyState>
      ) : (
        <div className="ux-tablewrap">
          <table className="ux-table ux-table--stack">
            <thead>
              <tr>
                <th>Synergy business</th>
                <th>Status</th>
                <th>Account owner</th>
                <th>Notes</th>
                {canEdit ? <th aria-label="Actions" /> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.code}>
                  <td><span className="ux-cell-main">{businessLabel(r.code)}</span></td>
                  <td data-label="Status">
                    <StatusMark tone={RELATIONSHIP_TONE[r.status] ?? "neutral"}>{labelOf(RELATIONSHIP_STATUSES, r.status)}</StatusMark>
                  </td>
                  <td data-label="Owner">{r.owner_id ? ownerName.get(r.owner_id) ?? "Former team member" : <span className="ux-muted">Nobody yet</span>}</td>
                  <td data-label="Notes" className="ux-muted">{r.notes ?? "—"}</td>
                  {canEdit ? (
                    <td>
                      <div className="ux-rowactions">
                        <button type="button" className="ux-textbtn ux-textbtn--strong" onClick={() => setEditing(r)}>Edit</button>
                        {isAdmin ? <button type="button" className="ux-textbtn ux-textbtn--danger" onClick={() => remove(r.code)}>Remove</button> : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canEdit && rows.length > 0 && unused.length > 0 ? (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="ux-textbtn ux-textbtn--strong" onClick={() => setEditing("new")}>+ Add a business</button>
        </div>
      ) : null}
      {editing ? (
        <BusinessDialog
          orgId={orgId}
          row={editing === "new" ? null : editing}
          choices={editing === "new" ? unused.map((b) => b.code) : []}
          people={people}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function BusinessDialog({
  orgId, row, choices, people, onClose,
}: {
  orgId: string;
  row: BusinessRow | null;
  choices: string[];
  people: { id: string; name: string }[];
  onClose: () => void;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(fd: FormData) {
    setSaving(true);
    setError("");
    const res = await setOrganisationBusiness(orgId, {
      business: row?.code ?? fd.get("business"),
      status: fd.get("status"),
      owner: fd.get("owner"),
      notes: fd.get("notes"),
    });
    setSaving(false);
    if (res.error) return setError(res.error);
    toast("Relationship saved.");
    onClose();
    router.refresh();
  }

  return (
    <Dialog onClose={onClose} labelledBy="biz-title">
      <>
        <h3 id="biz-title">{row ? businessLabel(row.code) : "Add a Synergy business"}</h3>
        <form action={submit} style={{ marginTop: 20 }}>
          {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
          <div className="ux-formgrid">
            {!row ? (
              <label className="ux-field ux-full">
                <span>Synergy business</span>
                <select className="ux-input ux-select" name="business" required defaultValue={choices[0]}>
                  {choices.map((c) => <option key={c} value={c}>{businessLabel(c)}</option>)}
                </select>
              </label>
            ) : null}
            <label className="ux-field">
              <span>Status</span>
              <select className="ux-input ux-select" name="status" defaultValue={row?.status ?? "prospect"}>
                {RELATIONSHIP_STATUSES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <label className="ux-field">
              <span>Account owner</span>
              <select className="ux-input ux-select" name="owner" defaultValue={row?.owner_id ?? ""}>
                <option value="">Nobody yet</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="ux-field ux-full">
              <span>Notes</span>
              <textarea className="ux-input" name="notes" rows={2} maxLength={2000} defaultValue={row?.notes ?? ""} />
            </label>
          </div>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="ux-btn ux-btn--primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
          </div>
        </form>
      </>
    </Dialog>
  );
}
