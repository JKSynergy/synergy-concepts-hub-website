"use client";

// "Pay to download" for a locked gallery. It starts the same Paystack payment
// as the invoice page, then Paystack sends the client back to this gallery,
// where PaymentReturn waits for the payment to be confirmed and opens the
// downloads. Without online payment it links to the invoice instead.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ux/feedback";
import { money } from "@/components/ux/primitives";
import type { DeliveryLock } from "@/lib/types";

export function PayToDownload({ lock, returnTo, compact = false }: { lock: DeliveryLock; returnTo: string; compact?: boolean }) {
  const { toast } = useFeedback();
  const [paying, setPaying] = useState(false);
  if (!lock.payInvoiceId) return null;
  const amount = lock.payInvoiceBalance ?? lock.balance;
  const several = (lock.openCount ?? 1) > 1;
  const label = several && lock.payInvoiceNumber
    ? `Pay ${lock.payInvoiceNumber} (${money(amount, lock.currency)})`
    : `Pay ${money(amount, lock.currency)} to download`;

  if (!lock.payOnline) {
    return (
      <a className="ux-btn ux-btn--primary" href={`/client/invoices/${lock.payInvoiceId}`} data-action="pay-to-download">
        {compact ? "Pay to download" : label}
      </a>
    );
  }

  async function pay() {
    setPaying(true);
    try {
      const res = await fetch("/api/paystack/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoiceId: lock.payInvoiceId, returnTo }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.authorization_url) {
        window.location.href = data.authorization_url;
        return;
      }
      toast(data.error || "Could not start the payment. Please try again.", "error");
    } catch {
      toast("Could not start the payment. Check your connection and try again.", "error");
    }
    setPaying(false);
  }

  return (
    <button type="button" className="ux-btn ux-btn--primary" onClick={pay} disabled={paying} data-action="pay-to-download">
      {paying ? "Opening payment…" : compact ? "Pay to download" : label}
    </button>
  );
}

/**
 * Shown after Paystack returns the client here (?paid=<invoice id>). The
 * payment is confirmed by Paystack's notice to the portal, usually within
 * seconds, so the page checks again every few seconds until that invoice is
 * settled: downloads open, or (when another invoice is still open) it says so.
 */
export function PaymentReturn({ lock }: { lock: DeliveryLock }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [state, setState] = useState<"idle" | "waiting" | "slow">("idle");
  const tries = useRef(0);
  const unlocked = lock.canDownload;
  const nextInvoice = lock.payInvoiceId;
  const openCount = lock.openCount ?? 0;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paid = params.get("paid");
    if (!paid) return;
    const clear = () => {
      ["paid", "trxref", "reference"].forEach((k) => params.delete(k));
      const qs = params.toString();
      window.history.replaceState({}, "", qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
      setState("idle");
    };
    if (unlocked) {
      clear();
      toast("Payment received. Your downloads are open.");
      return;
    }
    if (nextInvoice !== paid) {
      // That invoice is settled; another one on the project is still open.
      clear();
      toast(`Payment received. ${openCount} more invoice${openCount === 1 ? " is" : "s are"} still open on this project.`);
      return;
    }
    setState(tries.current >= 30 ? "slow" : "waiting");
    if (tries.current >= 30) return;
    const t = setTimeout(() => {
      tries.current += 1;
      router.refresh();
    }, 3000);
    return () => clearTimeout(t);
  }, [unlocked, nextInvoice, openCount, router, toast]);

  if (state === "idle") return null;
  return (
    <div className="ux-gal-note" role="status" aria-live="polite" data-note="payment-return">
      {state === "waiting"
        ? <>Thank you. We&apos;re confirming your payment with Paystack. This usually takes a few seconds, and your downloads open here as soon as it&apos;s through.</>
        : <>We haven&apos;t received confirmation from Paystack yet. If you completed the payment, it can take a few minutes. Refresh this page shortly, or contact us if it doesn&apos;t open.</>}
    </div>
  );
}
