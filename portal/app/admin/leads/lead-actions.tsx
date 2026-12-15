"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { setLeadStatus } from "@/lib/actions/bookings";
import { startQualificationFromEnquiry } from "@/lib/actions/sales-leads";
import { useFeedback } from "@/components/ux/feedback";

/**
 * Enquiry actions. "Qualify" opens the enquiry's sales lead, creating it the first
 * time (pressing it again, or by two people at once, opens the same lead). It does
 * not contact the enquirer or create a portal account; the enquiry stays as received.
 */
export default function LeadActions({
  leadId,
  status,
  name,
  salesLead,
}: {
  leadId: string;
  status: string;
  name?: string;
  salesLead?: { id: string; reference: string } | null;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [loading, setLoading] = useState(false);
  const [qualifying, startQualify] = useTransition();

  function qualify() {
    startQualify(async () => {
      const res = await startQualificationFromEnquiry(leadId);
      if (res.error || !res.id) {
        toast(res.error ?? "Qualification could not be started.", "error");
        return;
      }
      router.push(`/admin/qualification/${res.id}`);
    });
  }

  async function mark(next: "contacted" | "archived") {
    if (next === "archived") {
      const ok = await askConfirm({
        title: "Archive enquiry?",
        body: `${name ?? "This enquiry"} will be hidden from the open list. You can still find it with the status filter. Nothing is deleted.`,
        confirmLabel: "Archive",
        destructive: true,
      });
      if (!ok) return;
    }
    setLoading(true);
    const res = await setLeadStatus(leadId, next);
    setLoading(false);
    if (res.error) {
      toast(res.error, "error");
      return;
    }
    toast(next === "archived" ? "Enquiry archived." : "Marked as contacted.");
    router.refresh();
  }

  return (
    <div className="ux-rowactions">
      {salesLead ? (
        <Link href={`/admin/qualification/${salesLead.id}`} className="ux-textbtn ux-textbtn--strong">
          Lead {salesLead.reference}
        </Link>
      ) : (
        <button type="button" onClick={qualify} disabled={qualifying} className="ux-textbtn ux-textbtn--strong">
          {qualifying ? "Opening…" : "Qualify"}
        </button>
      )}
      {status === "converted" ? (
        <span className="ux-muted">Converted to client</span>
      ) : (
        <>
          {status !== "contacted" && (
            <button type="button" onClick={() => mark("contacted")} disabled={loading} className="ux-textbtn">
              Mark contacted
            </button>
          )}
          <button type="button" onClick={() => mark("archived")} disabled={loading} className="ux-textbtn ux-textbtn--danger">
            Archive
          </button>
        </>
      )}
    </div>
  );
}
