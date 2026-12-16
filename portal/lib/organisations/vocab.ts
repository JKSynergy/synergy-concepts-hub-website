// Closed vocabularies for organisations and contacts. Each list mirrors a CHECK
// constraint in migration 052; tests/organisations-vocab.test.ts keeps them identical.

type Option<T extends string> = { value: T; label: string };
const opts = <T extends string>(o: Option<T>[]) => o;

export const ORG_KINDS = opts([
  { value: "organisation", label: "Organisation" },
  { value: "individual", label: "Individual" },
] as const);

export const SECTORS = opts([
  { value: "hospitality", label: "Hotels and hospitality" },
  { value: "real_estate", label: "Real estate and property" },
  { value: "education", label: "Schools and universities" },
  { value: "healthcare", label: "Hospitals and healthcare" },
  { value: "religious", label: "Churches and religious organisations" },
  { value: "corporate", label: "Corporate business" },
  { value: "ngo", label: "NGOs and development" },
  { value: "government", label: "Government" },
  { value: "media", label: "Media and entertainment" },
  { value: "retail", label: "Retail and consumer" },
  { value: "manufacturing", label: "Manufacturing and industry" },
  { value: "finance", label: "SACCOs, banks and finance" },
  { value: "other", label: "Other" },
] as const);

export const LIFECYCLES = opts([
  { value: "prospect", label: "Prospect" },
  { value: "client", label: "Client" },
  { value: "former_client", label: "Former client" },
  { value: "partner", label: "Partner" },
] as const);

export const RESEARCH_STATUSES = opts([
  { value: "unresearched", label: "Not researched" },
  { value: "researching", label: "Researching" },
  { value: "verified", label: "Verified" },
  { value: "needs_update", label: "Needs update" },
] as const);

export const LEAD_SOURCES = opts([
  { value: "website_enquiry", label: "Website enquiry" },
  { value: "referral", label: "Referral" },
  { value: "research", label: "Our research" },
  { value: "event", label: "Event" },
  { value: "social_media", label: "Social media" },
  { value: "walk_in", label: "Walk-in or visit" },
  { value: "existing_client", label: "Existing client" },
  { value: "procurement_notice", label: "Procurement notice" },
  { value: "other", label: "Other" },
] as const);

export const RELATIONSHIP_STATUSES = opts([
  { value: "prospect", label: "Prospect" },
  { value: "active_client", label: "Active client" },
  { value: "former_client", label: "Former client" },
  { value: "partner", label: "Partner" },
  { value: "not_a_fit", label: "Not a fit" },
] as const);

export const CONTACT_ROLES = opts([
  { value: "decision_maker", label: "Decision-maker" },
  { value: "management", label: "Management" },
  { value: "marketing", label: "Marketing" },
  { value: "procurement", label: "Procurement" },
  { value: "finance", label: "Finance" },
  { value: "technical", label: "Technical" },
  { value: "other", label: "Other" },
] as const);

export const CHANNELS = opts([
  { value: "phone", label: "Phone call" },
  { value: "email", label: "Email" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "visit", label: "In-person visit" },
] as const);

export const CONSENT_BASES = opts([
  { value: "published_business_contact", label: "Published business contact" },
  { value: "provided_by_contact", label: "Given to us by the person" },
  { value: "referral", label: "Referral (with permission)" },
  { value: "existing_relationship", label: "Existing working relationship" },
  { value: "other", label: "Other" },
] as const);

export const DUPLICATE_REASONS: Record<string, string> = {
  same_website: "Same website",
  same_name: "Same name",
  same_email: "Same email",
  same_phone: "Same phone number",
  email_domain: "Email matches their website",
  similar_name: "Similar name",
};

export const SUGGESTION_REASONS: Record<string, string> = {
  same_name: "Same company name",
  email_domain: "Email matches the organisation's website",
  contact_email: "Already a contact there",
};

export type OrgKind = (typeof ORG_KINDS)[number]["value"];
export type Sector = (typeof SECTORS)[number]["value"];
export type Lifecycle = (typeof LIFECYCLES)[number]["value"];
export type ResearchStatus = (typeof RESEARCH_STATUSES)[number]["value"];
export type LeadSource = (typeof LEAD_SOURCES)[number]["value"];
export type RelationshipStatus = (typeof RELATIONSHIP_STATUSES)[number]["value"];
export type ContactRole = (typeof CONTACT_ROLES)[number]["value"];
export type Channel = (typeof CHANNELS)[number]["value"];
export type ConsentBasis = (typeof CONSENT_BASES)[number]["value"];

export function labelOf(list: readonly { value: string; label: string }[], value: string | null | undefined): string {
  if (!value) return "";
  return list.find((o) => o.value === value)?.label ?? value;
}

export const inList = (list: readonly { value: string }[], v: unknown): boolean =>
  typeof v === "string" && list.some((o) => o.value === v);

export const LIFECYCLE_TONE: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  prospect: "info",
  client: "success",
  former_client: "neutral",
  partner: "success",
};

export const RELATIONSHIP_TONE: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  prospect: "info",
  active_client: "success",
  former_client: "neutral",
  partner: "success",
  not_a_fit: "neutral",
};

export const RESEARCH_TONE: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  unresearched: "neutral",
  researching: "info",
  verified: "success",
  needs_update: "warning",
};
