// Data for the proposal PDF (Client Acquisition, Phase 6), built from database rows. Pure and
// unit-tested. An approved version is shown with its frozen totals, so its PDF is the same
// every time; a draft is shown with a preview of the totals and marked "Draft, not for sending".
import { computeTotals } from "../proposals/totals.ts";
import { BUSINESS_UNITS } from "../business-units.ts";

export type ProposalPdfLine = {
  section: string | null; description: string; detail: string | null; quantity: number | string; unit: string | null;
  unit_price: number | string; kind: string; position?: number;
};
export type ProposalPdfInput = {
  proposal: { reference: string; doc_type: string; title: string; business: string; currency: string; status: string };
  version: {
    version: number; summary: string | null; scope_included: string | null; scope_excluded: string | null;
    deliverables: string | null; timeline: string | null; assumptions: string | null; payment_terms: string | null;
    valid_until: string | null; tax_label: string | null; tax_rate: number | string; subtotal: number | string | null;
    discount_total: number | string | null; tax_amount: number | string | null; total: number | string | null;
    approved_at: string | null; sent_at: string | null; created_at: string;
  };
  lines: ProposalPdfLine[];
  organisation: { name: string; district?: string | null } | null;
  contact: { full_name: string; job_title?: string | null; email?: string | null } | null;
};

export type ProposalPdfDoc = {
  title: string; reference: string; revision: string; businessName: string; draft: boolean;
  issueDate: string; validUntil: string | null; documentTitle: string; currency: string;
  addressee: { organisation: string | null; contact: string | null; contactSub: string | null };
  sections: { heading: string; body: string }[];
  groups: { section: string | null; lines: ProposalPdfDoc["discounts"]; subtotal: number }[];
  discounts: { description: string; detail: string | null; quantity: number; unit: string | null; unitPrice: number; amount: number }[];
  totals: { subtotal: number; discount: number; taxLabel: string | null; tax: number; total: number };
  paymentTerms: string | null;
};

const n = (v: unknown) => (v === null || v === undefined || v === "" ? 0 : Number(v));
const amount = (q: number, p: number) => Math.round(q * p * 100) / 100;

export function buildProposalPdf(input: ProposalPdfInput): ProposalPdfDoc {
  const { proposal: p, version: v } = input;
  const draft = !v.approved_at;
  const lines = input.lines.slice().sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  // Frozen totals once approved; a preview for a draft.
  const preview = computeTotals(lines, v.tax_rate);
  const totals = draft
    ? { subtotal: preview.subtotal, discount: preview.discount_total, tax: preview.tax_amount, total: preview.total }
    : { subtotal: n(v.subtotal), discount: n(v.discount_total), tax: n(v.tax_amount), total: n(v.total) };

  type Row = ProposalPdfDoc["discounts"][number];
  const groups: ProposalPdfDoc["groups"] = [];
  const discounts: Row[] = [];
  for (const l of lines) {
    const q = n(l.quantity);
    const price = n(l.unit_price);
    const row: Row = { description: l.description, detail: l.detail, quantity: q, unit: l.unit, unitPrice: price, amount: amount(q, price) };
    if (l.kind === "discount") {
      discounts.push(row);
      continue;
    }
    let g = groups.find((x) => x.section === (l.section ?? null));
    if (!g) {
      g = { section: l.section ?? null, lines: [], subtotal: 0 };
      groups.push(g);
    }
    g.lines.push(row);
    g.subtotal = Math.round((g.subtotal + row.amount) * 100) / 100;
  }

  const sections = ([
    ["Summary", v.summary], ["What is included", v.scope_included], ["Deliverables", v.deliverables],
    ["Timeline", v.timeline], ["Not included", v.scope_excluded], ["Assumptions", v.assumptions],
  ] as [string, string | null][]).filter(([, body]) => body && body.trim()).map(([heading, body]) => ({ heading, body: (body as string).trim() }));

  const business = BUSINESS_UNITS.find((b) => b.code === p.business);
  const docTitle = p.doc_type === "proposal" ? "Proposal" : "Quotation";
  return {
    title: docTitle,
    reference: p.reference,
    revision: `Rev ${v.version}`,
    businessName: business?.name ?? "Synergy Concepts Hub",
    draft,
    issueDate: (v.sent_at ?? v.approved_at ?? v.created_at).slice(0, 10),
    validUntil: v.valid_until,
    documentTitle: p.title,
    currency: p.currency,
    addressee: {
      organisation: input.organisation?.name ?? null,
      contact: input.contact?.full_name ?? null,
      contactSub: [input.contact?.job_title, input.contact?.email].filter(Boolean).join(" · ") || null,
    },
    sections,
    groups,
    discounts,
    totals: { subtotal: totals.subtotal, discount: totals.discount, taxLabel: n(v.tax_rate) > 0 ? v.tax_label : null, tax: totals.tax, total: totals.total },
    paymentTerms: v.payment_terms?.trim() || null,
  };
}

/** "UGX 1,500,000" or "USD 1,250.50": decimals only when there are any. */
export function pdfMoney(value: number, currency: string): string {
  const digits = Number.isInteger(value) ? 0 : 2;
  return `${currency} ${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

/** A safe download name: "PRO-2027-0004-Rev2.pdf". */
export function proposalFileName(reference: string, version: number, draft: boolean): string {
  return `${reference.replace(/[^A-Za-z0-9-]/g, "")}-Rev${version}${draft ? "-DRAFT" : ""}.pdf`;
}
