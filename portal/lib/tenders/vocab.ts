// Vocabulary for tenders and RFQs (Client Acquisition, Phase 5). The values match the
// CHECK constraints in migrations 063 and 064 (a unit test compares them); the labels
// are what people see. Sources are captured by hand only: nothing is scraped or fetched.

type Opt<T extends string> = { value: T; label: string };
const opts = <T extends string>(list: Opt<T>[]) => list;
const labelOf = (list: readonly Opt<string>[], v: string | null | undefined) =>
  list.find((o) => o.value === v)?.label ?? (v ? v.replace(/_/g, " ") : "");

export const TENDER_TYPES = opts([
  { value: "rfq", label: "Request for quotation (RFQ)" },
  { value: "rfp", label: "Request for proposal (RFP)" },
  { value: "itt", label: "Invitation to tender (ITT)" },
  { value: "eoi", label: "Expression of interest (EOI)" },
  { value: "supplier_registration", label: "Supplier registration or prequalification" },
  { value: "service_request", label: "Direct service request" },
  { value: "partnership", label: "Partnership or sponsorship call" },
  { value: "other", label: "Other" },
] as const);
export type TenderType = (typeof TENDER_TYPES)[number]["value"];
export const typeLabel = (v: string | null | undefined) => labelOf(TENDER_TYPES, v);
export const SHORT_TYPE: Record<string, string> = {
  rfq: "RFQ", rfp: "RFP", itt: "ITT", eoi: "EOI", supplier_registration: "Registration",
  service_request: "Service request", partnership: "Partnership", other: "Other",
};
/** No bid value is needed to approve these. */
export const NO_BID_VALUE_TYPES = new Set(["supplier_registration", "eoi"]);

export const SOURCES = opts([
  { value: "direct_invitation", label: "Direct invitation" },
  { value: "email_invitation", label: "Email invitation" },
  { value: "referral", label: "Referral" },
  { value: "procurement_portal", label: "Procurement portal" },
  { value: "newspaper", label: "Newspaper advert" },
  { value: "issuer_website", label: "Issuer's website" },
  { value: "social_media", label: "Social media" },
  { value: "existing_client", label: "Existing client" },
  { value: "partner", label: "Partner" },
  { value: "other", label: "Other" },
] as const);
export const sourceLabel = (v: string | null | undefined) => labelOf(SOURCES, v);

export const STATUSES = opts([
  { value: "identified", label: "Identified" },
  { value: "screening", label: "Screening" },
  { value: "assessing", label: "Assessing" },
  { value: "decision_pending", label: "Awaiting decision" },
  { value: "preparing", label: "Preparing" },
  { value: "internal_review", label: "Internal review" },
  { value: "approved", label: "Approved to submit" },
  { value: "submitted", label: "Submitted" },
  { value: "evaluation", label: "Under evaluation" },
  { value: "awarded", label: "Awarded" },
  { value: "not_awarded", label: "Not awarded" },
  { value: "no_bid", label: "No bid" },
  { value: "dismissed", label: "Dismissed" },
  { value: "withdrawn", label: "Withdrawn" },
  { value: "cancelled_by_issuer", label: "Cancelled by issuer" },
  { value: "lapsed", label: "Deadline missed" },
] as const);
export type TenderStatus = (typeof STATUSES)[number]["value"];
export const statusLabel = (v: string | null | undefined) => labelOf(STATUSES, v);
export const TERMINAL = new Set<string>(["awarded", "not_awarded", "no_bid", "dismissed", "withdrawn", "cancelled_by_issuer", "lapsed"]);

/** Status mark tone. A plain function in a shared module so server pages and client tables can both use it. */
export const statusTone = (s: string): "success" | "warning" | "neutral" | "info" =>
  s === "awarded" ? "success" : s === "not_awarded" || s === "lapsed" ? "warning" : TERMINAL.has(s) ? "neutral"
    : s === "decision_pending" || s === "internal_review" ? "warning" : "info";
export const PRE_SUBMISSION = new Set<string>(["identified", "screening", "assessing", "decision_pending", "preparing", "internal_review", "approved"]);
export const isTerminal = (s: string) => TERMINAL.has(s);
export const isStatus = (v: unknown): v is TenderStatus => typeof v === "string" && STATUSES.some((s) => s.value === v);

/** The fixed move matrix (plan §9.2), identical to tender_move_allowed() in migration 063. */
export const MOVES: Record<string, readonly string[]> = {
  identified: ["screening", "dismissed", "cancelled_by_issuer"],
  screening: ["assessing", "dismissed", "cancelled_by_issuer"],
  assessing: ["decision_pending", "dismissed", "cancelled_by_issuer", "lapsed"],
  decision_pending: ["preparing", "no_bid", "assessing"],
  preparing: ["internal_review", "withdrawn", "cancelled_by_issuer", "lapsed"],
  internal_review: ["approved", "preparing"],
  approved: ["submitted", "preparing", "withdrawn", "lapsed"],
  submitted: ["evaluation", "awarded", "not_awarded", "cancelled_by_issuer", "withdrawn"],
  evaluation: ["awarded", "not_awarded", "cancelled_by_issuer", "withdrawn"],
};
export const moveAllowed = (from: string, to: string) => (MOVES[from] ?? []).includes(to);
/** Moves with their own step (decision, approval, submission, outcome) rather than the generic move. */
export const DEDICATED_MOVES: Record<string, string> = {
  "decision_pending>preparing": "decide", "decision_pending>no_bid": "decide",
  "internal_review>approved": "approve", "approved>submitted": "submit",
  "submitted>awarded": "outcome", "submitted>not_awarded": "outcome",
  "evaluation>awarded": "outcome", "evaluation>not_awarded": "outcome",
};
/** Only an administrator makes these moves (plan §9.3). */
export const ADMIN_MOVES = new Set(["approved>preparing", "approved>withdrawn", "submitted>withdrawn", "evaluation>withdrawn"]);
/** Going back needs a note. */
export const BACK_MOVES = new Set(["decision_pending>assessing", "internal_review>preparing", "approved>preparing"]);
/** Closing without an outcome needs a note. */
export const CLOSING_WITH_NOTE = new Set(["dismissed", "withdrawn", "cancelled_by_issuer", "lapsed"]);

export const NO_BID_REASONS = opts([
  { value: "not_our_services", label: "Not our services" },
  { value: "not_eligible", label: "We are not eligible" },
  { value: "missing_documents", label: "Missing mandatory documents" },
  { value: "insufficient_capacity", label: "Not enough capacity" },
  { value: "deadline_too_short", label: "Deadline too short" },
  { value: "value_too_low", label: "Value too low" },
  { value: "commercial_risk", label: "Commercial risk" },
  { value: "location", label: "Location" },
  { value: "conflict_of_interest", label: "Conflict of interest" },
  { value: "strategic", label: "Strategic choice" },
  { value: "other", label: "Other" },
] as const);
export const LOSS_REASONS = opts([
  { value: "price", label: "Price" },
  { value: "technical_score", label: "Technical score" },
  { value: "experience", label: "Experience" },
  { value: "non_compliance", label: "Non-compliance" },
  { value: "late", label: "Late submission" },
  { value: "incumbent", label: "Incumbent supplier kept" },
  { value: "cancelled_award", label: "Award cancelled" },
  { value: "no_feedback", label: "No feedback given" },
  { value: "other", label: "Other" },
] as const);
export const WITHDRAW_REASONS = opts([
  { value: "capacity", label: "Capacity" },
  { value: "commercial", label: "Commercial" },
  { value: "requirements_changed", label: "Requirements changed" },
  { value: "other", label: "Other" },
] as const);
export const WIN_FACTORS = opts([
  { value: "price", label: "Price" },
  { value: "quality", label: "Quality" },
  { value: "portfolio", label: "Portfolio" },
  { value: "relationship", label: "Relationship" },
  { value: "speed", label: "Speed" },
  { value: "local_presence", label: "Local presence" },
  { value: "other", label: "Other" },
] as const);
export function reasonsFor(status: string) {
  if (status === "no_bid" || status === "dismissed") return NO_BID_REASONS;
  if (status === "not_awarded") return LOSS_REASONS;
  if (status === "withdrawn") return WITHDRAW_REASONS;
  return [];
}
export const reasonLabel = (status: string, v: string | null | undefined) => labelOf(reasonsFor(status), v);
export const winFactorLabel = (v: string) => labelOf(WIN_FACTORS, v);

export const RECOMMENDATIONS = opts([
  { value: "bid", label: "Bid" },
  { value: "no_bid", label: "Do not bid" },
  { value: "need_info", label: "Need more information" },
] as const);
export const recommendationLabel = (v: string | null | undefined) => labelOf(RECOMMENDATIONS, v);

export const SUBMISSION_METHODS = opts([
  { value: "email", label: "Email" },
  { value: "portal", label: "Procurement portal" },
  { value: "physical", label: "Physical delivery" },
  { value: "other", label: "Other" },
] as const);
export const methodLabel = (v: string | null | undefined) => labelOf(SUBMISSION_METHODS, v);

export const VALUE_BASES = opts([
  { value: "unknown", label: "Not known" },
  { value: "issuer_budget", label: "Issuer's budget" },
  { value: "our_estimate", label: "Our estimate" },
] as const);
export const valueBasisLabel = (v: string | null | undefined) => labelOf(VALUE_BASES, v);
export const CURRENCIES = ["UGX", "USD"] as const;

export const TEAM_ROLES = opts([
  { value: "technical", label: "Technical" },
  { value: "financial", label: "Financial" },
  { value: "documents", label: "Documents" },
  { value: "reviewer", label: "Reviewer" },
  { value: "other", label: "Other" },
] as const);
export const teamRoleLabel = (v: string | null | undefined) => labelOf(TEAM_ROLES, v);
export const MAX_TEAM = 15;

// ── Assessment (plan §10) ─────────────────────────────────────────────────────────────────
export const KNOCKOUTS = ["services_match", "eligibility", "mandatory_documents_available", "deadline_feasible"] as const;
export const SCORED = ["relevant_experience", "technical_capacity", "financial_capacity", "delivery_capacity",
  "commercial_attractiveness", "risk"] as const;
export const CRITERIA = [...KNOCKOUTS, ...SCORED] as const;
export type Criterion = (typeof CRITERIA)[number];
export const CRITERION_LABELS: Record<Criterion, string> = {
  services_match: "Matches our services",
  eligibility: "We are eligible",
  mandatory_documents_available: "Mandatory documents available",
  deadline_feasible: "Deadline is feasible",
  relevant_experience: "Relevant experience",
  technical_capacity: "Technical capacity",
  financial_capacity: "Financial capacity",
  delivery_capacity: "Delivery capacity",
  commercial_attractiveness: "Commercial attractiveness",
  risk: "Risk (strong means low risk)",
};
export const KNOCKOUT_RATINGS = ["pass", "fail", "unknown"] as const;
export const SCORED_RATINGS = ["strong", "partial", "weak", "unknown"] as const;
export const RATING_LABELS: Record<string, string> = {
  pass: "Pass", fail: "Fail", strong: "Strong", partial: "Partial", weak: "Weak", unknown: "Unknown",
};
export const isKnockout = (c: string) => (KNOCKOUTS as readonly string[]).includes(c);
export const ratingsFor = (c: string): readonly string[] => (isKnockout(c) ? KNOCKOUT_RATINGS : SCORED_RATINGS);

export const BANDS = {
  blocked: { label: "Blocked", hint: "A knockout criterion fails." },
  insufficient: { label: "Not enough information", hint: "More than five criteria are unknown." },
  favourable: { label: "Favourable", hint: "All knockouts pass and nothing is weak." },
  mixed: { label: "Mixed", hint: "Some criteria are weak or unknown." },
} as const;
export type Band = keyof typeof BANDS;

// ── Requirements and documents (plan §11) ─────────────────────────────────────────────────
export const REQUIREMENT_CATEGORIES = opts([
  { value: "eligibility", label: "Eligibility" },
  { value: "statutory_document", label: "Statutory document" },
  { value: "company_profile", label: "Company profile" },
  { value: "experience", label: "Experience or references" },
  { value: "technical_proposal", label: "Technical proposal" },
  { value: "financial_proposal", label: "Financial proposal" },
  { value: "form", label: "Form or declaration" },
  { value: "sample_or_portfolio", label: "Sample or portfolio" },
  { value: "security_or_bond", label: "Security or bond" },
  { value: "site_visit", label: "Site visit" },
  { value: "other", label: "Other" },
] as const);
export const requirementCategoryLabel = (v: string | null | undefined) => labelOf(REQUIREMENT_CATEGORIES, v);
export const REQUIREMENT_STATUSES = opts([
  { value: "pending", label: "Pending" },
  { value: "in_progress", label: "In progress" },
  { value: "ready", label: "Ready" },
  { value: "not_applicable", label: "Not applicable" },
  { value: "waived", label: "Waived" },
] as const);
export const requirementStatusLabel = (v: string | null | undefined) => labelOf(REQUIREMENT_STATUSES, v);
export const REQUIREMENT_DONE = new Set(["ready", "not_applicable", "waived"]);

export const DOCUMENT_CATEGORIES = opts([
  { value: "notice", label: "Notice or invitation" },
  { value: "addendum", label: "Addendum" },
  { value: "clarification", label: "Clarification" },
  { value: "technical_submission", label: "Technical submission" },
  { value: "financial_submission", label: "Financial submission" },
  { value: "supporting", label: "Supporting document" },
  { value: "submission_receipt", label: "Submission receipt" },
  { value: "award_letter", label: "Award letter" },
  { value: "regret_letter", label: "Regret letter" },
  { value: "other", label: "Other" },
] as const);
export const documentCategoryLabel = (v: string | null | undefined) => labelOf(DOCUMENT_CATEGORIES, v);

export const LIBRARY_TYPES = opts([
  { value: "incorporation", label: "Certificate of incorporation or registration" },
  { value: "tin", label: "TIN certificate" },
  { value: "tax_clearance", label: "Tax clearance certificate" },
  { value: "trading_licence", label: "Trading licence" },
  { value: "nssf", label: "NSSF certificate" },
  { value: "vat_registration", label: "VAT registration" },
  { value: "company_profile", label: "Company profile" },
  { value: "portfolio", label: "Portfolio or previous work" },
  { value: "bank_reference", label: "Bank reference" },
  { value: "insurance", label: "Insurance" },
  { value: "other", label: "Other" },
] as const);
export const libraryTypeLabel = (v: string | null | undefined) => labelOf(LIBRARY_TYPES, v);

/** The approved file types (bucket tender-documents, migration 064). No macro formats. */
export const FILE_TYPES = {
  "application/pdf": { ext: ["pdf"], label: "PDF" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { ext: ["docx"], label: "Word" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { ext: ["xlsx"], label: "Excel" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { ext: ["pptx"], label: "PowerPoint" },
  "image/jpeg": { ext: ["jpg", "jpeg"], label: "JPEG" },
  "image/png": { ext: ["png"], label: "PNG" },
} as const;
export type FileMime = keyof typeof FILE_TYPES;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const ACCEPT_ATTR = ".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png";
export const BUCKET = "tender-documents";

export const HISTORY_LABELS: Record<string, string> = {
  created: "Created", edited: "Edited", status_changed: "Moved", owner_changed: "Owner changed",
  team_added: "Added to the team", team_removed: "Removed from the team", business_changed: "Businesses changed",
  assessed: "Criterion rated", recommended: "Recommendation", decided: "Bid decision",
  requirement_added: "Requirement added", requirement_changed: "Requirement changed", requirement_removed: "Requirement removed",
  document_added: "Document added", document_archived: "Document archived", approved: "Submission approved",
  submitted: "Submitted", outcome_recorded: "Outcome recorded", reopened: "Reopened", archived: "Archived", restored: "Restored",
};

/** List views (plan §14). Admin-only views are filtered out for staff. */
export const VIEWS = [
  { value: "open", label: "Open", admin: false },
  { value: "mine", label: "Mine", admin: false },
  { value: "decision", label: "Awaiting decision", admin: true },
  { value: "review", label: "In review", admin: true },
  { value: "submitted", label: "Submitted", admin: false },
  { value: "closed", label: "Closed", admin: false },
  { value: "all", label: "All", admin: false },
] as const;
export type View = (typeof VIEWS)[number]["value"];
