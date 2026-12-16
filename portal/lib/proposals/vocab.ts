// Vocabulary for proposals and quotations (Client Acquisition, Phase 6). The values match
// the CHECK constraints in migration 067 and the move matrix in proposal_move_allowed (a
// unit test compares them); the labels are what people see.

type Opt<T extends string> = { value: T; label: string };
const opts = <T extends string>(list: Opt<T>[]) => list;
const labelOf = (list: readonly Opt<string>[], v: string | null | undefined) =>
  list.find((o) => o.value === v)?.label ?? (v ? v.replace(/_/g, " ") : "");

export const DOC_TYPES = opts([
  { value: "quotation", label: "Quotation" },
  { value: "proposal", label: "Proposal" },
] as const);
export const docTypeLabel = (v: string | null | undefined) => labelOf(DOC_TYPES, v);

export const STATUSES = opts([
  { value: "draft", label: "Draft" },
  { value: "in_review", label: "Awaiting approval" },
  { value: "approved", label: "Approved, not sent" },
  { value: "sent", label: "Sent" },
  { value: "accepted", label: "Accepted" },
  { value: "declined", label: "Declined" },
  { value: "withdrawn", label: "Withdrawn" },
] as const);
export type ProposalStatus = (typeof STATUSES)[number]["value"];
export const statusLabel = (v: string | null | undefined) => labelOf(STATUSES, v);
export const TERMINAL = new Set<string>(["accepted", "declined", "withdrawn"]);
export const OPEN_STATUSES = STATUSES.map((s) => s.value).filter((s) => !TERMINAL.has(s));

/** Same as proposal_move_allowed in migration 067. */
export const MOVES: Record<string, readonly string[]> = {
  draft: ["in_review", "approved", "withdrawn"],
  in_review: ["draft", "approved", "withdrawn"],
  approved: ["sent", "draft", "withdrawn"],
  sent: ["accepted", "declined", "draft", "withdrawn"],
  accepted: [],
  declined: [],
  withdrawn: [],
};
export const moveAllowed = (from: string, to: string) => (MOVES[from] ?? []).includes(to);

export const STATUS_TONE: Record<string, "neutral" | "info" | "warning" | "success" | "danger"> = {
  draft: "neutral", in_review: "warning", approved: "info", sent: "info",
  accepted: "success", declined: "danger", withdrawn: "neutral",
};

export const SENT_CHANNELS = opts([
  { value: "email", label: "Email" },
  { value: "hand_delivery", label: "Hand delivery" },
  { value: "portal_upload", label: "Uploaded to the client's portal" },
  { value: "procurement_portal", label: "Procurement portal" },
  { value: "other", label: "Other" },
] as const);
export const channelLabel = (v: string | null | undefined) => labelOf(SENT_CHANNELS, v);

export const DECLINE_REASONS = opts([
  { value: "price", label: "Price" },
  { value: "scope", label: "Scope did not fit" },
  { value: "timing", label: "Timing" },
  { value: "chose_competitor", label: "Chose another supplier" },
  { value: "budget_withdrawn", label: "Budget withdrawn" },
  { value: "no_response", label: "No response" },
  { value: "other", label: "Other" },
] as const);
export const declineLabel = (v: string | null | undefined) => labelOf(DECLINE_REASONS, v);

export const WITHDRAW_REASONS = opts([
  { value: "superseded", label: "Replaced by another proposal" },
  { value: "client_request", label: "Client asked us to withdraw" },
  { value: "capacity", label: "We cannot deliver it" },
  { value: "error", label: "Created by mistake" },
  { value: "other", label: "Other" },
] as const);
export const withdrawLabel = (v: string | null | undefined) => labelOf(WITHDRAW_REASONS, v);

export const BILLING_CYCLES = opts([
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "semi_annual", label: "Every six months" },
  { value: "annual", label: "Yearly" },
] as const);

export const CURRENCIES = ["UGX", "USD"] as const;
export const ITEM_KINDS = ["charge", "discount"] as const;
export const MAX_LINES = 200;
export const DEFAULT_VALID_DAYS = 30;

export const HISTORY_LABELS: Record<string, string> = {
  created: "Created", edited: "Edited", version_created: "New version started", version_edited: "Content edited",
  items_replaced: "Lines changed", submitted: "Sent for approval", returned: "Returned for changes",
  approved: "Approved", sent: "Sent to the client", accepted: "Accepted", declined: "Declined",
  withdrawn: "Withdrawn", acceptance_revoked: "Acceptance revoked", owner_changed: "Owner changed",
  archived: "Archived", restored: "Restored", signed_copy_added: "Signed copy added",
  handover: "Handed over to delivery", delivery_record_created: "Delivery record created",
};

/** Signed acceptance copies (migration 070). */
export const SIGNED_BUCKET = "proposal-documents";
export const MAX_SIGNED_BYTES = 10 * 1024 * 1024;
