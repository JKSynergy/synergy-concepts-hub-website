// Prospect import (CLIENT-ACQUISITION-PROSPECT-IMPORT-PLAN.md §2, decisions §7): turns rows of the
// "SCH Prospects 2027" sheet (All prospects tab, CSV) and the outreach list into calls of the
// portal's own audited functions. Pure: no I/O. Used by scripts/import-prospects-2027.mjs and tests.
// Imported by tests with --experimental-strip-types: keep imports relative.

export const SHEET_COLUMNS = [
  "prospect_id", "organisation_name", "sector", "sub_type", "size_indicator", "location_area", "city", "website",
  "facebook_url", "instagram_url", "tiktok_url", "linkedin_url", "x_url", "youtube_url", "public_email", "public_phone",
  "contact_page_url", "website_quality", "social_activity", "video_use", "online_presence_observations", "fit_services",
  "lead_brand", "pitch_angle", "priority", "status", "next_action", "notes", "sources", "date_checked",
] as const;
export const OUTREACH_COLUMNS = ["prospect_id", "contacted_email", "message_id", "thread_id", "sent_at", "subject", "bounce_message_id", "bounced_at"] as const;

export type Row = Record<string, string>;

export const SECTOR_MAP: Record<string, string> = {
  "hotels & hospitality": "hospitality",
  "restaurants & event venues": "hospitality",
  "tours & travel": "hospitality",
  "hospitals & health": "healthcare",
  "schools": "education",
  "private universities & colleges": "education",
  "real estate": "real_estate",
  "churches & ministries": "religious",
  "private companies": "corporate",
  "ngos & foundations": "ngo",
  "saccos & microfinance": "finance",
};
export const BRAND_MAP: Record<string, string> = {
  "synergy concepts hub": "concepts_hub",
  "synergy capture films": "capture_films",
  "synergy creative hub": "creative_hub",
  "synergy academy": "academy",
};
const BRAND_NAMES: Record<string, string> = {
  concepts_hub: "Concepts Hub", capture_films: "Capture Films", creative_hub: "Creative Hub", academy: "Academy",
};
const SOCIAL: [string, string][] = [
  ["facebook_url", "facebook"], ["instagram_url", "instagram"], ["tiktok_url", "tiktok"],
  ["linkedin_url", "linkedin"], ["x_url", "x"], ["youtube_url", "youtube"],
];
const ID_RE = /^[A-Z]{3}-[A-Z]{2,4}-\d{3}$/;
const EMAIL_RE = /^[^@\s<>"(),;]+@[^@\s<>"(),;]+\.[^@\s<>"(),;]{2,}$/;

// ── CSV ─────────────────────────────────────────────────────────────────────────────────────────

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF). Returns rows keyed by the header. */
export function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c !== "")) rows.push(row);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

export function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ── Cleaning ────────────────────────────────────────────────────────────────────────────────────

/** Several values in one cell: split on separators and keep the order. */
export function splitValues(cell: string): string[] {
  return (cell ?? "").split(/\s*(?:[;|,\n]|\s\/\s|\bor\b)\s*/i).map((v) => v.trim()).filter(Boolean);
}
export function emailsOf(cell: string): string[] {
  return [...new Set(splitValues(cell).map((v) => v.replace(/^mailto:/i, "").toLowerCase()).filter((v) => EMAIL_RE.test(v) && v.length <= 254))];
}
export function phonesOf(cell: string): string[] {
  return [...new Set(splitValues(cell).filter((v) => /\d{6,}/.test(v.replace(/[\s()+-]/g, ""))).map((v) => v.slice(0, 40)))];
}
/** A full web address, or null. Adds https:// to a bare domain; takes the first of several. */
export function urlOf(cell: string): string | null {
  const first = (cell ?? "").trim().split(/\s+\|\s+|\s+/)[0] ?? "";
  if (!first) return null;
  const u = /^https?:\/\//i.test(first) ? first : `https://${first.replace(/^\/+/, "")}`;
  return /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(u) && u.length <= 300 ? u : null;
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// ── Mapping ─────────────────────────────────────────────────────────────────────────────────────

export type OrgPlan = {
  prospect_id: string;
  external_ref: string;
  business: string | null;
  priority: number | null;
  members: string[];
  payload: Record<string, unknown>;
  needs: string;
  issues: string[];
};

/** One sheet row (plus the rows grouped under it) → the save_organization payload. */
export function mapProspect(row: Row, ownerId: string, members: Row[] = []): OrgPlan {
  const issues: string[] = [];
  const id = row.prospect_id;
  const sector = SECTOR_MAP[(row.sector ?? "").trim().toLowerCase()] ?? null;
  if (!sector) issues.push(`unknown sector "${row.sector}" (left empty)`);
  const business = BRAND_MAP[(row.lead_brand ?? "").trim().toLowerCase()] ?? null;
  if (!business) issues.push(`unknown lead brand "${row.lead_brand}"`);
  const pr = Number.parseInt(row.priority ?? "", 10);
  const priority = pr >= 1 && pr <= 5 ? pr : null;

  const emails = emailsOf(row.public_email);
  const phones = phonesOf(row.public_phone);
  const rawWebsite = (row.website ?? "").trim();
  const website = urlOf(rawWebsite);
  if (rawWebsite && !website) issues.push(`website "${rawWebsite}" is not a web address (left out)`);
  const social: Record<string, string> = {};
  for (const [col, key] of SOCIAL) {
    const u = urlOf(row[col] ?? "");
    if (u) social[key] = u;
    else if ((row[col] ?? "").trim()) issues.push(`${col} is not a web address (left out)`);
  }

  const description = [
    row.size_indicator ? `Size: ${row.size_indicator}` : "",
    row.online_presence_observations ? `Online presence (checked ${row.date_checked || "2026"}): ${row.online_presence_observations}` : "",
    [row.website_quality && `website ${row.website_quality}`, row.social_activity && `social media ${row.social_activity}`,
      row.video_use && `video ${row.video_use}`].filter(Boolean).length
      ? `Research rating: ${[row.website_quality && `website ${row.website_quality}`, row.social_activity && `social media ${row.social_activity}`, row.video_use && `video ${row.video_use}`].filter(Boolean).join("; ")}.`
      : "",
    emails.length > 1 ? `Other public emails: ${emails.slice(1).join(", ")}` : "",
    phones.length > 1 ? `Other public phones: ${phones.slice(1).join(", ")}` : "",
    row.contact_page_url ? `Contact page: ${row.contact_page_url}` : "",
    members.length ? `Also covers: ${members.map((m) => `${m.organisation_name} (${m.prospect_id})`).join("; ")}` : "",
    row.notes ? `Research notes: ${row.notes}` : "",
    row.sources ? `Sources: ${row.sources}` : "",
    `Imported from SCH Prospects 2027 (${[id, ...members.map((m) => m.prospect_id)].join(", ")}).`,
  ].filter(Boolean).join("\n\n");
  const needs = [
    row.fit_services ? `Fit: ${row.fit_services}` : "",
    row.pitch_angle ? `Pitch: ${row.pitch_angle}` : "",
  ].filter(Boolean).join("\n");

  const payload: Record<string, unknown> = {
    kind: "organisation",
    name: clip(row.organisation_name.trim(), 200),
    sector,
    org_type: row.sub_type ? clip(row.sub_type, 120) : null,
    address: row.location_area ? clip(row.location_area, 500) : null,
    district: row.city ? clip(row.city, 80) : null,
    website,
    social_links: social,
    public_email: emails[0] ?? null,
    public_phone: phones[0] ?? null,
    description: clip(description, 4000),
    potential_needs: needs ? clip(needs, 4000) : null,
    lead_source: "research",
    research_status: "researching",
    lifecycle: "prospect",
    owner_id: ownerId,
  };
  return { prospect_id: id, external_ref: `sheet:${id}`, business, priority, members: members.map((m) => m.prospect_id), payload, needs, issues };
}

export type OutreachPlan = {
  prospect_id: string;
  org_prospect_id: string;
  events: Record<string, unknown>[];
  issues: string[];
};

const kampalaDay = (iso: string) =>
  new Date(Date.parse(iso) + 3 * 3600e3).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** One outreach row → a 'sent' event (opening the lead) and, if it bounced, a 'bounced' event. */
export function mapOutreach(o: Row, prospect: Row | undefined, orgProspectId: string): OutreachPlan {
  const issues: string[] = [];
  const events: Record<string, unknown>[] = [];
  if (!prospect) issues.push(`prospect ${o.prospect_id} is not in the sheet`);
  if (!o.message_id || !o.thread_id) issues.push("message_id and thread_id are required");
  const sentAt = Date.parse(o.sent_at ?? "");
  if (Number.isNaN(sentAt)) issues.push(`sent_at "${o.sent_at}" is not a date and time`);
  if (issues.length || !prospect) return { prospect_id: o.prospect_id, org_prospect_id: orgProspectId, events, issues };
  const business = BRAND_MAP[(prospect.lead_brand ?? "").trim().toLowerCase()];
  const pr = Number.parseInt(prospect.priority ?? "", 10);
  const sentIso = new Date(sentAt).toISOString();
  events.push({
    event: "sent", message_id: o.message_id, thread_id: o.thread_id, occurred_at: sentIso,
    prospect_ref: orgProspectId, business,
    subject: o.subject || "Outreach email",
    summary: o.contacted_email ? `Sent to ${o.contacted_email}.` : undefined,
    counterpart_email: EMAIL_RE.test(o.contacted_email ?? "") ? o.contacted_email.toLowerCase() : undefined,
    lead_title: clip(`${BRAND_NAMES[business] ?? "Synergy"} outreach: ${prospect.organisation_name}`, 160),
    needs: [prospect.fit_services ? `Fit: ${prospect.fit_services}` : "", prospect.pitch_angle ? `Pitch: ${prospect.pitch_angle}` : ""].filter(Boolean).join("\n") || undefined,
    source_detail: clip(`Cold email, SCH Prospects 2027 (${o.prospect_id}), ${kampalaDay(sentIso)}`, 300),
    priority: pr >= 1 && pr <= 5 ? pr : undefined,
  });
  if (o.bounce_message_id) {
    const b = Date.parse(o.bounced_at ?? "");
    events.push({
      event: "bounced", message_id: o.bounce_message_id, thread_id: o.thread_id,
      occurred_at: Number.isNaN(b) ? sentIso : new Date(b).toISOString(),
      subject: o.subject || "Outreach email",
      summary: o.contacted_email ? `The email to ${o.contacted_email} could not be delivered.` : "The email could not be delivered.",
    });
  }
  return { prospect_id: o.prospect_id, org_prospect_id: orgProspectId, events, issues };
}

export type ImportPlan = {
  orgs: OrgPlan[];
  outreach: OutreachPlan[];
  problems: string[];
};

/**
 * Builds the whole plan. A prospects row may carry `group_with` = the prospect_id of the row it belongs
 * under (decision 4): it becomes part of that organisation's description, not an organisation of its own,
 * and outreach to it is recorded on the group's organisation.
 */
export function buildPlan(prospects: Row[], outreach: Row[], ownerId: string): ImportPlan {
  const problems: string[] = [];
  const byId = new Map<string, Row>();
  for (const r of prospects) {
    if (!ID_RE.test(r.prospect_id ?? "")) { problems.push(`row with prospect_id "${r.prospect_id}" skipped: not an SCH id`); continue; }
    if (!r.organisation_name || r.organisation_name.trim().length < 2) { problems.push(`${r.prospect_id} skipped: no name`); continue; }
    if (byId.has(r.prospect_id)) { problems.push(`${r.prospect_id} appears twice; the second row is skipped`); continue; }
    byId.set(r.prospect_id, r);
  }
  const leaderOf = (id: string) => {
    const g = (byId.get(id)?.group_with ?? "").trim();
    return g && byId.has(g) && !(byId.get(g)?.group_with ?? "").trim() ? g : id;
  };
  for (const r of byId.values()) {
    const g = (r.group_with ?? "").trim();
    if (g && leaderOf(r.prospect_id) === r.prospect_id) problems.push(`${r.prospect_id}: group_with ${g} is not a top-level prospect; imported on its own`);
  }
  const members = new Map<string, Row[]>();
  for (const r of byId.values()) {
    const l = leaderOf(r.prospect_id);
    if (l !== r.prospect_id) members.set(l, [...(members.get(l) ?? []), r]);
  }
  const orgs = [...byId.values()].filter((r) => leaderOf(r.prospect_id) === r.prospect_id)
    .map((r) => mapProspect(r, ownerId, members.get(r.prospect_id) ?? []));
  const seenMsg = new Set<string>();
  const plans: OutreachPlan[] = [];
  for (const o of outreach) {
    if (o.message_id && seenMsg.has(o.message_id)) { problems.push(`message ${o.message_id} listed twice; the second is skipped`); continue; }
    if (o.message_id) seenMsg.add(o.message_id);
    plans.push(mapOutreach(o, byId.get(o.prospect_id), byId.has(o.prospect_id) ? leaderOf(o.prospect_id) : o.prospect_id));
  }
  // Sent in time order, so the newest email to a group sets its follow-up.
  plans.sort((a, b) => String(a.events[0]?.occurred_at ?? "").localeCompare(String(b.events[0]?.occurred_at ?? "")));
  return { orgs, outreach: plans, problems };
}
