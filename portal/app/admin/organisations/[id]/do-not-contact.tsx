"use client";

// Do not contact (migration 073): staff can set it with a reason; only an administrator can
// allow contact again. The database checks the role and the reason again and audits both.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { setDoNotContact } from "@/lib/actions/organisations";

export default function DoNotContactButton({
  kind, id, orgId, name, marked, isAdmin, small = false,
}: {
  kind: "organization" | "contact";
  id: string;
  orgId?: string;
  name: string;
  marked: boolean;
  isAdmin: boolean;
  small?: boolean;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  if (marked && !isAdmin) return null;
  const turningOn = !marked;

  async function submit() {
    setError("");
    if (reason.trim().length < 5) return setError("Give the reason (at least 5 characters).");
    setSaving(true);
    const res = await setDoNotContact(kind, id, turningOn, reason, orgId);
    setSaving(false);
    if (res.error) return setError(res.error);
    toast(turningOn ? "Marked do not contact." : "Contact allowed again.");
    setOpen(false);
    setReason("");
    router.refresh();
  }

  const cls = `ux-btn ux-btn--secondary${small ? " ux-btn--sm" : ""}`;
  return (
    <>
      <button type="button" className={cls} onClick={() => setOpen(true)}>
        {turningOn ? "Do not contact…" : "Allow contact…"}
      </button>
      {open ? (
        <Dialog onClose={() => setOpen(false)} labelledBy="dnc-title" maxWidth={520}>
          <>
            <h3 id="dnc-title">{turningOn ? `Do not contact ${name}` : `Allow contact with ${name} again`}</h3>
            <p className="ux-desc">
              {turningOn
                ? "Use this when they asked not to be contacted. Outreach records it, and only an administrator can undo it."
                : "Only do this when they have agreed to be contacted again."}
            </p>
            <div style={{ marginTop: 16 }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <label className="ux-field ux-full">
                <span>Reason</span>
                <input className="ux-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)}
                  placeholder={turningOn ? "e.g. Replied asking to be removed" : "e.g. Called us and asked for a quote"} />
              </label>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="button" className={turningOn ? "ux-btn ux-btn--danger" : "ux-btn ux-btn--primary"} onClick={submit} disabled={saving}>
                  {saving ? "Saving…" : turningOn ? "Do not contact" : "Allow contact"}
                </button>
              </div>
            </div>
          </>
        </Dialog>
      ) : null}
    </>
  );
}
