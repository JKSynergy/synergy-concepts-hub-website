// Input checks for organisations and contacts, run by the server actions before
// the database functions (which repeat the essentials). Pure and unit-tested.
import { isBusinessCode, type BusinessCode } from "../business-units.ts";
import {
  CHANNELS, CONSENT_BASES, CONTACT_ROLES, LEAD_SOURCES, LIFECYCLES, ORG_KINDS, RELATIONSHIP_STATUSES,
  RESEARCH_STATUSES, SECTORS, inList,
} from "./vocab.ts";

export type OrganisationInput = {
  kind: string;
  name: string;
  sector: string | null;
  sub_sector: string | null;
  org_type: string | null;
  district: string | null;
  address: string | null;
  latitude: string | null;
  longitude: string | null;
  website: string | null;
  social_links: Record<string, string>;
  public_phone: string | null;
  public_email: string | null;
  description: string | null;
  potential_needs: string | null;
  lead_source: string | null;
  research_status: string;
  lifecycle: string;
  owner_id: string | null;
};

export type ContactInput = {
  full_name: string;
  job_title: string | null;
  department: string | null;
  phone: string | null;
  email: string | null;
  contact_role: string;
  preferred_channel: string | null;
  notes: string | null;
  source: string | null;
  consent_basis: string | null;
};

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^[+()\d\s./-]{7,40}$/;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/** Trimmed text or null; anything that is not a string becomes null. */
export function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\r\n/g, "\n").trim();
  return s === "" ? null : s.slice(0, max);
}

/** "serena.co.ug" -> "https://serena.co.ug". Returns null if it cannot be a web address. */
export function normaliseWebsite(v: unknown): string | null {
  const s = clean(v, 300);
  if (!s) return null;
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".") || /\s/.test(withScheme)) return null;
    return withScheme.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

const SOCIAL_KEYS = ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube"] as const;
export const SOCIAL_LABELS: Record<(typeof SOCIAL_KEYS)[number], string> = {
  facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", x: "X (Twitter)", tiktok: "TikTok", youtube: "YouTube",
};
export { SOCIAL_KEYS };

function coord(v: unknown, limit: number, label: string, errors: string[]): string | null {
  const s = clean(v, 20);
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || Math.abs(n) > limit) {
    errors.push(`${label} must be a number between -${limit} and ${limit}.`);
    return null;
  }
  return String(Math.round(n * 1e6) / 1e6);
}

export function validateOrganisation(raw: Record<string, unknown>): Result<OrganisationInput> {
  const errors: string[] = [];
  const name = clean(raw.name, 200);
  if (!name || name.length < 2) errors.push("Enter the organisation's name.");

  const pick = (key: string, list: readonly { value: string }[], label: string, fallback: string | null) => {
    const v = clean(raw[key], 40);
    if (v === null) return fallback;
    if (!inList(list, v)) {
      errors.push(`Choose a valid ${label}.`);
      return fallback;
    }
    return v;
  };

  const websiteRaw = clean(raw.website, 300);
  const website = normaliseWebsite(websiteRaw);
  if (websiteRaw && !website) errors.push("The website must be a web address such as serena.co.ug.");

  const email = clean(raw.public_email, 254)?.toLowerCase() ?? null;
  if (email && !EMAIL_RE.test(email)) errors.push("The public email address is not valid.");
  const phone = clean(raw.public_phone, 40);
  if (phone && !PHONE_RE.test(phone)) errors.push("The public phone number is not valid.");

  const social: Record<string, string> = {};
  const socialRaw = (raw.social_links && typeof raw.social_links === "object" ? raw.social_links : {}) as Record<string, unknown>;
  for (const key of SOCIAL_KEYS) {
    const s = clean(socialRaw[key], 300);
    if (!s) continue;
    const url = normaliseWebsite(s);
    if (!url) errors.push(`The ${SOCIAL_LABELS[key]} link must be a full web address.`);
    else social[key] = url;
  }

  const owner = clean(raw.owner_id, 40);
  if (owner && !isUuid(owner)) errors.push("Choose a valid owner.");

  const value: OrganisationInput = {
    kind: pick("kind", ORG_KINDS, "type", "organisation")!,
    name: name ?? "",
    sector: pick("sector", SECTORS, "sector", null),
    sub_sector: clean(raw.sub_sector, 120),
    org_type: clean(raw.org_type, 120),
    district: clean(raw.district, 80),
    address: clean(raw.address, 500),
    latitude: coord(raw.latitude, 90, "Latitude", errors),
    longitude: coord(raw.longitude, 180, "Longitude", errors),
    website,
    social_links: social,
    public_phone: phone,
    public_email: email,
    description: clean(raw.description, 4000),
    potential_needs: clean(raw.potential_needs, 4000),
    lead_source: pick("lead_source", LEAD_SOURCES, "lead source", null),
    research_status: pick("research_status", RESEARCH_STATUSES, "research status", "unresearched")!,
    lifecycle: pick("lifecycle", LIFECYCLES, "relationship status", "prospect")!,
    owner_id: owner && isUuid(owner) ? owner : null,
  };
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

export function validateContact(raw: Record<string, unknown>): Result<ContactInput> {
  const errors: string[] = [];
  const full_name = clean(raw.full_name, 160);
  if (!full_name || full_name.length < 2) errors.push("Enter the contact's name.");
  const email = clean(raw.email, 254)?.toLowerCase() ?? null;
  if (email && !EMAIL_RE.test(email)) errors.push("The email address is not valid.");
  const phone = clean(raw.phone, 40);
  if (phone && !PHONE_RE.test(phone)) errors.push("The phone number is not valid.");
  const role = clean(raw.contact_role, 40) ?? "other";
  if (!inList(CONTACT_ROLES, role)) errors.push("Choose a valid contact role.");
  const channel = clean(raw.preferred_channel, 40);
  if (channel && !inList(CHANNELS, channel)) errors.push("Choose a valid preferred channel.");
  const consent = clean(raw.consent_basis, 40);
  if (consent && !inList(CONSENT_BASES, consent)) errors.push("Choose where the contact details came from.");

  const value: ContactInput = {
    full_name: full_name ?? "",
    job_title: clean(raw.job_title, 120),
    department: clean(raw.department, 120),
    phone,
    email,
    contact_role: role,
    preferred_channel: channel,
    notes: clean(raw.notes, 4000),
    source: clean(raw.source, 200),
    consent_basis: consent,
  };
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

export function validateBusinessRelationship(raw: {
  business: unknown; status: unknown; owner: unknown; notes: unknown;
}): Result<{ business: BusinessCode; status: string; owner: string | null; notes: string | null }> {
  const errors: string[] = [];
  if (!isBusinessCode(raw.business)) errors.push("Choose a Synergy business.");
  const status = clean(raw.status, 40) ?? "prospect";
  if (!inList(RELATIONSHIP_STATUSES, status)) errors.push("Choose a valid relationship status.");
  const owner = clean(raw.owner, 40);
  if (owner && !isUuid(owner)) errors.push("Choose a valid account owner.");
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { business: raw.business as BusinessCode, status, owner, notes: clean(raw.notes, 2000) } };
}
