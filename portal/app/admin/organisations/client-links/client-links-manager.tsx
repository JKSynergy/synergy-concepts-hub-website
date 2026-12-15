"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ux/feedback";
import { EmptyState } from "@/components/ux/primitives";
import { createOrganisationFromClients, linkClientAccount, type DuplicateCandidate } from "@/lib/actions/organisations";
import { SUGGESTION_REASONS } from "@/lib/organisations/vocab";
import { DuplicateReview } from "../organisation-form";
import { Dialog } from "@/components/ux/dialog";

export type CandidateGroup = {
  key: string;
  company: string | null;
  suggestion: { id: string; name: string; reason: string } | null;
  accounts: { id: string; email: string; name: string | null; phone: string | null; archived: boolean }[];
};

type Org = { id: string; name: string; district: string | null };

export default function ClientLinksManager({ groups, organisations }: { groups: CandidateGroup[]; organisations: Org[] }) {
  if (groups.length === 0) {
    return (
      <EmptyState title="Every client account is linked.">
        New client accounts appear here until an administrator links them to an organisation.
      </EmptyState>
    );
  }
  return (
    <>
      <p className="ux-muted" style={{ fontSize: 13, margin: "0 0 16px" }}>
        {groups.reduce((n, g) => n + g.accounts.length, 0)} unlinked accounts in {groups.length} groups. Groups with a suggested
        organisation are listed first.
      </p>
      {groups.map((g) => <GroupCard key={g.key} group={g} organisations={organisations} />)}
    </>
  );
}

function GroupCard({ group, organisations }: { group: CandidateGroup; organisations: Org[] }) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [selected, setSelected] = useState<string[]>(group.accounts.map((a) => a.id));
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const isPerson = group.key.startsWith("person:");
  const title = group.company ?? group.accounts[0]?.name ?? group.accounts[0]?.email ?? "Client";

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  async function linkTo(orgId: string, orgName: string) {
    if (selected.length === 0) return toast("Choose at least one account.", "error");
    const ok = await askConfirm({
      title: `Link ${selected.length} ${selected.length === 1 ? "account" : "accounts"} to ${orgName}?`,
      body: "Each person is also recorded as a contact of the organisation. The accounts, their projects and invoices are not otherwise changed. You can unlink later.",
      confirmLabel: "Link",
    });
    if (!ok) return;
    setBusy(true);
    for (const id of selected) {
      const res = await linkClientAccount(id, orgId, true);
      if (res.error) {
        setBusy(false);
        toast(res.error, "error");
        router.refresh();
        return;
      }
    }
    setBusy(false);
    toast(`Linked to ${orgName}.`);
    router.refresh();
  }

  return (
    <section className="ux-card">
      <div className="ux-card-header">
        <h2>{title}</h2>
        <p className="ux-muted">{isPerson ? "No company name on the account" : `${group.accounts.length} ${group.accounts.length === 1 ? "account" : "accounts"} with this company name`}</p>
      </div>
      <div style={{ padding: "8px 16px 16px" }}>
        {group.accounts.map((a) => (
          <label key={a.id} className="ux-row" style={{ gap: 12, alignItems: "center", cursor: "pointer" }}>
            <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} aria-label={`Include ${a.name ?? a.email}`} />
            <span className="ux-row-main">
              {a.name ?? a.email}
              <small>{[a.email, a.phone, a.archived ? "archived account" : null].filter(Boolean).join(" · ")}</small>
            </span>
            <Link href={`/admin/clients/${a.id}`} className="ux-row-end ux-textbtn">View account</Link>
          </label>
        ))}

        <div className="ux-filters" style={{ marginTop: 16 }}>
          {group.suggestion ? (
            <button
              type="button" className="ux-btn ux-btn--primary" disabled={busy}
              onClick={() => linkTo(group.suggestion!.id, group.suggestion!.name)}
            >
              Link to {group.suggestion.name}
            </button>
          ) : null}
          <button type="button" className={group.suggestion ? "ux-btn ux-btn--secondary" : "ux-btn ux-btn--primary"} disabled={busy} onClick={() => setCreating(true)}>
            Create a new {isPerson ? "record" : "organisation"}
          </button>
          {organisations.length > 0 ? (
            <>
              <select className="ux-input ux-select" aria-label="Another organisation" value={other} onChange={(e) => setOther(e.target.value)}>
                <option value="">Or choose another organisation…</option>
                {organisations.map((o) => <option key={o.id} value={o.id}>{o.name}{o.district ? ` (${o.district})` : ""}</option>)}
              </select>
              {other ? (
                <button type="button" className="ux-btn ux-btn--secondary" disabled={busy}
                  onClick={() => linkTo(other, organisations.find((o) => o.id === other)?.name ?? "this organisation")}>
                  Link
                </button>
              ) : null}
            </>
          ) : null}
        </div>
        {group.suggestion ? (
          <p className="ux-muted" style={{ fontSize: 12.5, margin: "10px 0 0" }}>
            Suggested because: {SUGGESTION_REASONS[group.suggestion.reason] ?? group.suggestion.reason}. Check before linking.
          </p>
        ) : null}
      </div>
      {creating ? (
        <CreateDialog
          defaultName={title}
          defaultKind={isPerson ? "individual" : "organisation"}
          profileIds={selected}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </section>
  );
}

function CreateDialog({
  defaultName, defaultKind, profileIds, onClose,
}: { defaultName: string; defaultKind: string; profileIds: string[]; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [name, setName] = useState(defaultName);
  const [kind, setKind] = useState(defaultKind);
  const [error, setError] = useState("");
  const [dupes, setDupes] = useState<DuplicateCandidate[] | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(confirmDuplicate: boolean) {
    if (profileIds.length === 0) return setError("Choose at least one account.");
    setSaving(true);
    setError("");
    const res = await createOrganisationFromClients(profileIds, { name, kind }, confirmDuplicate);
    setSaving(false);
    if (res.duplicates) return setDupes(res.duplicates);
    if (res.error) {
      setDupes(null);
      return setError(res.error);
    }
    toast("Organisation created and accounts linked.");
    onClose();
    router.refresh();
  }

  return (
    <Dialog onClose={onClose} labelledBy="create-from-clients-title">
      <>
        <h3 id="create-from-clients-title">Create an organisation for {profileIds.length} {profileIds.length === 1 ? "account" : "accounts"}</h3>
        <p className="ux-desc">The organisation is recorded as a client, and each account holder becomes a contact. You can add the other details afterwards.</p>
        {dupes ? (
          <DuplicateReview duplicates={dupes} saving={saving} onBack={() => setDupes(null)} onConfirm={() => submit(true)} confirmLabel="Create a separate organisation" />
        ) : (
          <div style={{ marginTop: 20 }}>
            {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
            <div className="ux-formgrid">
              <label className="ux-field ux-full">
                <span>Name</span>
                <input className="ux-input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="ux-field ux-full">
                <span>Type</span>
                <select className="ux-input ux-select" value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="organisation">Organisation</option>
                  <option value="individual">Individual</option>
                </select>
              </label>
            </div>
            <div className="ux-dialog-actions">
              <button type="button" className="ux-btn ux-btn--secondary" onClick={onClose}>Cancel</button>
              <button type="button" className="ux-btn ux-btn--primary" disabled={saving} onClick={() => submit(false)}>
                {saving ? "Creating…" : "Create and link"}
              </button>
            </div>
          </div>
        )}
      </>
    </Dialog>
  );
}
