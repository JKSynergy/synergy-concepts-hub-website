/**
 * POST /api/integrations/outreach-events
 *
 * Records outreach emails (sent, bounced, replied) from the Claude Duet reply-watch routines.
 * Body: one event, or { events: [...] } with at most 50. See lib/outreach/events.ts for fields.
 *
 * Authentication: `Authorization: Bearer <OUTREACH_EVENTS_SECRET>` (at least 32 characters).
 * Fails closed when the secret or the integration account is not configured.
 *
 * Writes go through record_outreach_event (migration 073) signed in as the dedicated
 * "Outreach integration" staff account (OUTREACH_INTEGRATION_EMAIL / _PASSWORD), with the
 * public anon key. So RLS, the role checks and the audit log all apply, and the audit log
 * names that account. The service-role key is never used. Each event is recorded once per
 * mail message id; sending it again returns "duplicate".
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { canUseBusinessDevelopment } from "@/lib/security/roles";
import { bearerMatches, MAX_BODY_BYTES, parseBody, processEvents, type OutreachEvent } from "@/lib/outreach/events";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: NextRequest) {
  const secret = process.env.OUTREACH_EVENTS_SECRET;
  const email = process.env.OUTREACH_INTEGRATION_EMAIL;
  const password = process.env.OUTREACH_INTEGRATION_PASSWORD;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!secret || secret.length < 32 || !email || !password || !url || !anon) {
    return json({ ok: false, error: "Outreach events are not configured." }, 503);
  }
  if (!bearerMatches(req.headers.get("authorization"), secret)) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return json({ ok: false, error: "Send JSON." }, 415);
  }
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return json({ ok: false, error: "Request too large." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: "The body is not valid JSON." }, 400);
  }
  const parsed = parseBody(body);
  if ("error" in parsed) return json({ ok: false, error: parsed.error }, 400);

  const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: signInError } = await sb.auth.signInWithPassword({ email, password });
  if (signInError || !auth.user) {
    console.error("outreach events: integration sign-in failed", signInError?.status ?? "no user");
    return json({ ok: false, error: "The integration account could not sign in." }, 503);
  }
  try {
    // The account must be active staff; the database checks this again on every call.
    const { data: profile } = await sb.from("profiles").select("role, archived_at").eq("id", auth.user.id).single();
    if (!profile || profile.archived_at || !canUseBusinessDevelopment(profile.role)) {
      return json({ ok: false, error: "The integration account is not an active team member." }, 503);
    }
    const results = await processEvents(parsed.events, async (p: OutreachEvent) => {
      const { data, error } = await sb.rpc("record_outreach_event", { p });
      return { data, error };
    });
    const failed = results.some((r) => r.status === "failed");
    return json({ ok: !failed, results }, failed ? 500 : 200);
  } finally {
    // Local only: a global sign-out would end the session of a request running at the same time.
    await sb.auth.signOut({ scope: "local" }).catch(() => {});
  }
}
