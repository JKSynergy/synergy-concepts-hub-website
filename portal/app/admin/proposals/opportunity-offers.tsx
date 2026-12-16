"use client";

// Offers to the parent opportunity (plan §9.4): a click each, never automatic. Each one goes
// through the existing Phase 3 action (moveOpportunity), with its own checks; nothing here
// writes to the opportunity directly. Also the booking link (set_booking_opportunity).
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { moveOpportunity } from "@/lib/actions/pipeline";
import { setBookingOpportunity } from "@/lib/actions/proposals";
import { WON_REASONS, LOST_REASONS } from "@/lib/pipeline/stages";
import { formatAmount } from "@/lib/proposals/totals";

/** Declined-proposal reasons mapped to the opportunity's lost reasons (pre-selected only). */
const LOST_FROM_DECLINE: Record<string, string> = {
  price: "price", scope: "scope_changed", timing: "timing", chose_competitor: "competitor",
  budget_withdrawn: "no_budget", no_response: "unresponsive", other: "other",
};

type Offer =
  | { kind: "submitted"; reference: string }
  | { kind: "won"; reference: string; total: number; currency: string }
  | { kind: "lost"; reference: string; declineReason: string | null };

export function OpportunityOffer({ opportunityId, offer }: { opportunityId: string; offer: Offer }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [gaps, setGaps] = useState<string[]>([]);
  const [busy, start] = useTransition();
  const text = offer.kind === "submitted" ? `${offer.reference} was sent. Move the opportunity to Proposal submitted?`
    : offer.kind === "won" ? `${offer.reference} was accepted. Mark the opportunity won, with a confirmed value of ${formatAmount(offer.total, offer.currency)}?`
    : `${offer.reference} was declined. Record the opportunity as lost?`;
  const submit = (form: HTMLFormElement) => {
    const fd = new FormData(form);
    const raw: Record<string, unknown> = { stage: offer.kind === "submitted" ? "proposal_submitted" : offer.kind, note: fd.get("note") || null };
    if (offer.kind !== "submitted") raw.reason = fd.get("reason");
    if (offer.kind === "won") { raw.confirmed_value = offer.total.toFixed(2); raw.currency = offer.currency; }
    setError(""); setGaps([]);
    start(async () => {
      const r = await moveOpportunity(opportunityId, raw);
      if (r.error) { setError(r.error); setGaps(r.gaps ?? []); return; }
      toast("Opportunity updated.");
      setOpen(false);
      router.refresh();
    });
  };
  return (
    <div className="ux-notice ux-nextaction">
      <span>{text}</span>
      <button type="button" className="ux-textbtn ux-textbtn--strong" onClick={() => setOpen(true)}>Review</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy="dlg-offer" maxWidth={560}>
          <>
            <h3 id="dlg-offer">Update the opportunity</h3>
            <div className="ux-desc">{text} The opportunity&apos;s own checks apply; nothing else changes.</div>
            <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); submit(e.currentTarget); }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}{gaps.length ? ` (${gaps.join(", ").replace(/_/g, " ")})` : ""}</div> : null}
              <div className="ux-formgrid">
                {offer.kind !== "submitted" ? (
                  <label className="ux-field"><span>Reason</span>
                    <select name="reason" className="ux-input ux-select" required
                      defaultValue={offer.kind === "lost" ? LOST_FROM_DECLINE[offer.declineReason ?? ""] ?? "" : ""}>
                      <option value="" disabled>Choose</option>
                      {(offer.kind === "won" ? WON_REASONS : LOST_REASONS).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                    </select>
                  </label>
                ) : null}
                <label className="ux-field ux-full"><span>Note</span><textarea name="note" className="ux-input" rows={2} maxLength={2000} /></label>
              </div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Not now</button>
                <button type="submit" className="ux-btn ux-btn--primary" disabled={busy}>{busy ? "Saving…" : "Update opportunity"}</button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </div>
  );
}

export function BookingLinker({ opportunityId, bookings }: {
  opportunityId: string; bookings: { id: string; label: string; linked: boolean }[];
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const [choice, setChoice] = useState("");
  const unlinked = bookings.filter((b) => !b.linked);
  const run = (bookingId: string, link: boolean) => {
    setError("");
    start(async () => {
      const r = await setBookingOpportunity(bookingId, link ? opportunityId : null);
      if (r.error) { setError(r.error); return; }
      toast(link ? "Booking linked." : "Booking unlinked.");
      setChoice("");
      router.refresh();
    });
  };
  return (
    <div>
      {bookings.filter((b) => b.linked).map((b) => (
        <div key={b.id} className="ux-row ux-row--plain">
          <span className="ux-row-main">{b.label}</span>
          <span className="ux-row-end"><button type="button" className="ux-textbtn" disabled={busy} onClick={() => run(b.id, false)}>Unlink</button></span>
        </div>
      ))}
      {unlinked.length ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
          <select className="ux-input ux-select" style={{ flex: 1, minWidth: 0 }} aria-label="Booking to link" value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">Link a booking from this organisation…</option>
            {unlinked.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
          </select>
          <button type="button" className="ux-btn ux-btn--secondary" style={{ flexShrink: 0, whiteSpace: "nowrap" }} disabled={!choice || busy}
            onClick={() => run(choice, true)}>Link</button>
        </div>
      ) : null}
      {error ? <div className="ux-notice ux-notice--error" role="alert" style={{ marginTop: 8 }}>{error}</div> : null}
    </div>
  );
}
