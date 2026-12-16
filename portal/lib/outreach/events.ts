// Outreach events (migration 073): validation and processing for POST /api/integrations/outreach-events.
// The route signs in as the dedicated "Outreach integration" staff account and calls
// record_outreach_event once per event, so the database checks the role, applies its own
// rules and writes the audit log. Nothing here uses the service-role key.
// Imported by tests with --experimental-strip-types: keep imports relative and type-only.
import { createHash, timingSafeEqual } from "node:crypto";

export const MAX_EVENTS = 50;
export const MAX_BODY_BYTES = 256 * 1024;

export type OutreachEvent = {
  event: "sent" | "bounced" | "replied";
  message_id: string;
  thread_id?: string;
  occurred_at?: string;
  subject?: string;
  summary?: string;
  counterpart_email?: string;
  from_name?: string;
  prospect_ref?: string;
  lead_id?: string;
  business?: string;
  lead_title?: string;
  needs?: string;
  source_detail?: string;
  priority?: number;
  opt_out?: boolean;
};

export type EventResult = {
  index: number;
  message_id?: string;
  status: "created" | "duplicate" | "unmatched" | "rejected" | "failed";
  lead_reference?: string;
  activity_reference?: string;
  task_reference?: string;
  lead_created?: boolean;
  warnings?: string[];
  error?: string;
};

const ID = /^[A-Za-z0-9._@+-]{1,200}$/;
const PROSPECT = /^[A-Za-z0-9._-]{1,60}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s<>"]{1,64}@[^@\s<>"]{1,190}\.[^@\s<>"]{2,}$/;
const BUSINESSES = new Set(["concepts_hub", "capture_films", "creative_hub", "academy"]);
// Text limits match what the database keeps.
const TEXT_LIMITS: Record<string, number> = {
  subject: 180, summary: 6000, from_name: 160, lead_title: 160, needs: 2000, source_detail: 300,
};

/** Constant-time check of `Authorization: Bearer <secret>`. False when no secret is configured. */
export function bearerMatches(header: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 32) return false;
  const h = header ?? "";
  if (!h.startsWith("Bearer ")) return false;
  const a = createHash("sha256").update(h.slice(7)).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);
// Control characters other than tab and newline are dropped from free text.
const clean = (v: string) => v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

/** Validate one event. Unknown fields are dropped. */
export function parseEvent(raw: unknown): { event: OutreachEvent } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Each event must be an object." };
  const r = raw as Record<string, unknown>;
  const kind = str(r.event);
  if (kind !== "sent" && kind !== "bounced" && kind !== "replied") return { error: "event must be sent, bounced or replied." };
  const message_id = str(r.message_id);
  if (!message_id || !ID.test(message_id)) return { error: "message_id is required (letters, digits and . _ @ + -)." };
  const e: OutreachEvent = { event: kind, message_id };

  const thread = str(r.thread_id);
  if (thread !== undefined && thread !== "") {
    if (!ID.test(thread)) return { error: "thread_id is not valid." };
    e.thread_id = thread;
  }
  if (kind === "sent" && !e.thread_id) return { error: "A sent email needs its thread_id." };

  const at = str(r.occurred_at);
  if (at) {
    const t = Date.parse(at);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(at) || Number.isNaN(t)) return { error: "occurred_at must be an ISO 8601 date and time." };
    if (t > Date.now() + 5 * 60e3) return { error: "occurred_at cannot be in the future." };
    e.occurred_at = new Date(t).toISOString();
  }
  const email = str(r.counterpart_email);
  if (email) {
    if (!EMAIL.test(email) || email.length > 254) return { error: "counterpart_email is not a valid address." };
    e.counterpart_email = email.toLowerCase();
  }
  const prospect = str(r.prospect_ref);
  if (prospect) {
    if (!PROSPECT.test(prospect)) return { error: "prospect_ref is not valid." };
    e.prospect_ref = prospect;
  }
  const lead = str(r.lead_id);
  if (lead) {
    if (!UUID.test(lead)) return { error: "lead_id must be a UUID." };
    e.lead_id = lead.toLowerCase();
  }
  const business = str(r.business);
  if (business) {
    if (!BUSINESSES.has(business)) return { error: "business is not a Synergy business code." };
    e.business = business;
  }
  if (r.priority !== undefined && r.priority !== null) {
    if (!Number.isInteger(r.priority) || (r.priority as number) < 1 || (r.priority as number) > 5) {
      return { error: "priority must be a whole number from 1 to 5." };
    }
    e.priority = r.priority as number;
  }
  if (r.opt_out !== undefined) {
    if (typeof r.opt_out !== "boolean") return { error: "opt_out must be true or false." };
    if (r.opt_out && kind !== "replied") return { error: "Only a reply can ask not to be contacted." };
    e.opt_out = r.opt_out;
  }
  for (const [k, max] of Object.entries(TEXT_LIMITS)) {
    const v = str(r[k]);
    if (v) (e as Record<string, unknown>)[k] = clean(v).slice(0, max);
  }
  return { event: e };
}

/** Accepts one event object or { events: [...] } (at most MAX_EVENTS). */
export function parseBody(body: unknown): { events: (OutreachEvent | { error: string })[] } | { error: string } {
  if (!body || typeof body !== "object") return { error: "Send a JSON object." };
  const list = Array.isArray((body as { events?: unknown }).events) ? (body as { events: unknown[] }).events : [body];
  if (list.length === 0) return { error: "No events." };
  if (list.length > MAX_EVENTS) return { error: `At most ${MAX_EVENTS} events per request.` };
  return {
    events: list.map((raw) => {
      const p = parseEvent(raw);
      return "error" in p ? { error: p.error } : p.event;
    }),
  };
}

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
// Database refusals that are safe to pass back (they are the function's own messages).
const SAFE_CODES = new Set(["22023", "23514", "23505", "P0001", "P0002", "42501"]);

/** Records each event in order through record_outreach_event. One failure does not stop the rest. */
export async function processEvents(
  events: (OutreachEvent | { error: string })[],
  record: (p: OutreachEvent) => Promise<RpcResult>,
): Promise<EventResult[]> {
  const out: EventResult[] = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if ("error" in e) {
      out.push({ index: i, status: "rejected", error: e.error });
      continue;
    }
    const { data, error } = await record(e);
    if (error) {
      const safe = error.code && SAFE_CODES.has(error.code) && error.message && error.message.length < 200;
      out.push({ index: i, message_id: e.message_id, status: safe ? "rejected" : "failed",
        error: safe ? error.message : "The event could not be recorded." });
      continue;
    }
    const d = (data ?? {}) as Record<string, unknown>;
    const status = d.status === "created" || d.status === "duplicate" || d.status === "unmatched" ? d.status : "failed";
    out.push({
      index: i, message_id: e.message_id, status,
      lead_reference: (d.lead_reference as string) ?? undefined,
      activity_reference: (d.activity_reference as string) ?? undefined,
      task_reference: (d.task_reference as string) ?? undefined,
      lead_created: typeof d.lead_created === "boolean" ? d.lead_created : undefined,
      warnings: Array.isArray(d.warnings) && d.warnings.length ? (d.warnings as string[]) : undefined,
    });
  }
  return out;
}
