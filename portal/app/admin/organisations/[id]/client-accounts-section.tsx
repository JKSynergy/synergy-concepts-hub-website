"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { EmptyState } from "@/components/ux/primitives";
import { linkClientAccount, unlinkClientAccount } from "@/lib/actions/organisations";

export type Account = { id: string; label: string; email: string; archived: boolean };

export default function ClientAccountsSection({
  orgId,
  orgName,
  linked,
  unlinked,
  isAdmin,
  canLink,
}: {
  orgId: string;
  orgName: string;
  linked: Account[];
  unlinked: Account[];
  isAdmin: boolean;
  canLink: boolean;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [open, setOpen] = useState(false);

  async function unlink(a: Account) {
    const ok = await askConfirm({
      title: `Unlink ${a.label} from ${orgName}?`,
      body: "The client account and its projects and invoices are not changed. The person stays a contact of this organisation.",
      confirmLabel: "Unlink",
      destructive: true,
    });
    if (!ok) return;
    const res = await unlinkClientAccount(a.id, orgId);
    if (res.error) toast(res.error, "error");
    else {
      toast("Client account unlinked.");
      router.refresh();
    }
  }

  return (
    <>
      {linked.length === 0 ? (
        <EmptyState
          title="No client accounts linked"
          action={isAdmin && canLink && unlinked.length > 0 ? (
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(true)}>Link a client account</button>
          ) : undefined}
        >
          Portal accounts are created only for clients, never for prospects. An administrator links existing client accounts here.
        </EmptyState>
      ) : (
        <div>
          {linked.map((a) => (
            <div key={a.id} className="ux-row" style={{ alignItems: "center" }}>
              <Link href={`/admin/clients/${a.id}`} className="ux-row-main">
                {a.label}
                <small>{a.email}{a.archived ? " · archived account" : ""}</small>
              </Link>
              {isAdmin ? (
                <span className="ux-row-end">
                  <button type="button" className="ux-textbtn" onClick={() => unlink(a)}>Unlink</button>
                </span>
              ) : null}
            </div>
          ))}
          {isAdmin && canLink && unlinked.length > 0 ? (
            <div style={{ marginTop: 12 }}>
              <button type="button" className="ux-textbtn ux-textbtn--strong" onClick={() => setOpen(true)}>+ Link another client account</button>
            </div>
          ) : null}
        </div>
      )}
      {open ? <LinkDialog orgId={orgId} orgName={orgName} accounts={unlinked} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function LinkDialog({ orgId, orgName, accounts, onClose }: { orgId: string; orgName: string; accounts: Account[]; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [profile, setProfile] = useState("");
  const [q, setQ] = useState("");
  const [asContact, setAsContact] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const shown = accounts.filter((a) => !q.trim() || `${a.label} ${a.email}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 200);

  async function submit() {
    if (!profile) return setError("Choose a client account.");
    setSaving(true);
    const res = await linkClientAccount(profile, orgId, asContact);
    setSaving(false);
    if (res.error) return setError(res.error);
    toast("Client account linked.");
    onClose();
    router.refresh();
  }

  return (
    <Dialog onClose={onClose} labelledBy="link-title">
      <>
        <h3 id="link-title">Link a client account to {orgName}</h3>
        <p className="ux-desc">Only accounts not linked to any organisation are listed. Nothing else about the account changes.</p>
        <div style={{ marginTop: 20 }}>
          {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
          <div className="ux-formgrid">
            <label className="ux-field ux-full">
              <span>Find an account</span>
              <input className="ux-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, company or email" />
            </label>
            <label className="ux-field ux-full">
              <span>Client account</span>
              <select className="ux-input ux-select" value={profile} onChange={(e) => setProfile(e.target.value)} size={Math.min(8, Math.max(3, shown.length))}>
                {shown.map((a) => <option key={a.id} value={a.id}>{a.label} ({a.email})</option>)}
              </select>
            </label>
            <label className="ux-full" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
              <input type="checkbox" checked={asContact} onChange={(e) => setAsContact(e.target.checked)} />
              Also record this person as a contact of {orgName}
            </label>
          </div>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={onClose}>Cancel</button>
            <button type="button" className="ux-btn ux-btn--primary" onClick={submit} disabled={saving}>{saving ? "Linking…" : "Link account"}</button>
          </div>
        </div>
      </>
    </Dialog>
  );
}
