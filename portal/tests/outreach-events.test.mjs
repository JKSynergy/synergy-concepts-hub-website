// Outreach events endpoint (migration 073): validation, the bearer check, and processing
// through record_outreach_event on real Postgres (PGlite) as the integration staff account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb, seed, asUser } from "./helpers/db.mjs";
import { bearerMatches, parseBody, parseEvent, processEvents, MAX_EVENTS } from "../lib/outreach/events.ts";

const SECRET = "x".repeat(40);

test("bearer check: exact secret only, and never when the secret is missing or short", () => {
  assert.equal(bearerMatches(`Bearer ${SECRET}`, SECRET), true);
  assert.equal(bearerMatches(`Bearer ${SECRET}y`, SECRET), false);
  assert.equal(bearerMatches(SECRET, SECRET), false);
  assert.equal(bearerMatches(null, SECRET), false);
  assert.equal(bearerMatches("Bearer ", ""), false);
  assert.equal(bearerMatches("Bearer short", "short"), false, "a secret under 32 characters is refused");
  assert.equal(bearerMatches(`Bearer ${SECRET}`, undefined), false);
});

test("event validation keeps known fields only and refuses bad values", () => {
  const ok = parseEvent({ event: "replied", message_id: "18c1a2b3", thread_id: "18c0ffee", counterpart_email: "Info@Hotel.Example.Test",
    from_name: "Front\u0007 Desk", opt_out: false, injected: "DROP TABLE", occurred_at: "2026-12-15T09:30:00+03:00" });
  assert.ok("event" in ok);
  assert.equal(ok.event.counterpart_email, "info@hotel.example.test");
  assert.equal(ok.event.from_name, "Front Desk");
  assert.equal(ok.event.occurred_at, "2026-12-15T06:30:00.000Z");
  assert.equal("injected" in ok.event, false);
  const bad = [
    [{ event: "opened", message_id: "a" }, /event must be/],
    [{ event: "sent", message_id: "a" }, /thread_id/],
    [{ event: "bounced", message_id: "a b" }, /message_id/],
    [{ event: "bounced", message_id: "a", occurred_at: "yesterday" }, /ISO 8601/],
    [{ event: "bounced", message_id: "a", occurred_at: new Date(Date.now() + 3600e3).toISOString() }, /future/],
    [{ event: "replied", message_id: "a", counterpart_email: "not-an-email" }, /counterpart_email/],
    [{ event: "sent", message_id: "a", thread_id: "t", priority: 9 }, /priority/],
    [{ event: "sent", message_id: "a", thread_id: "t", opt_out: true }, /Only a reply/],
    [{ event: "sent", message_id: "a", thread_id: "t", business: "bakery" }, /business/],
    [{ event: "sent", message_id: "a", thread_id: "t", lead_id: "1" }, /UUID/],
    [{ event: "sent", message_id: "a", thread_id: "t", prospect_ref: "SCH HOT 1" }, /prospect_ref/],
  ];
  for (const [raw, re] of bad) {
    const r = parseEvent(raw);
    assert.ok("error" in r, JSON.stringify(raw));
    assert.match(r.error, re);
  }
  const long = parseEvent({ event: "bounced", message_id: "a", summary: "y".repeat(10000) });
  assert.equal(long.event.summary.length, 6000);
});

test("body: one event or a list of at most 50", () => {
  assert.equal(parseBody({ event: "bounced", message_id: "a" }).events.length, 1);
  assert.equal(parseBody({ events: [{ event: "bounced", message_id: "a" }, { event: "x" }] }).events.length, 2);
  assert.match(parseBody({ events: [] }).error, /No events/);
  assert.match(parseBody({ events: Array.from({ length: MAX_EVENTS + 1 }, (_, i) => ({ event: "bounced", message_id: `m${i}` })) }).error, /At most/);
  assert.match(parseBody(null).error, /JSON object/);
});

test("processing as the integration account records, de-duplicates and reports each event", async () => {
  const db = await createDb();
  const ids = await seed(db);
  const INTEG = "00000000-0000-0000-0000-0000000000d1";
  await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${INTEG}', 'outreach.integration@example.test');
    UPDATE public.profiles SET role = 'staff', full_name = 'Outreach integration' WHERE id = '${INTEG}';`);
  const rpc = (who, sql, args) => asUser(db, who, async () => (await db.query(`SELECT ${sql} AS r`, args)).rows[0].r);
  const org = await rpc(ids.staff, "public.save_organization(NULL, $1::jsonb, true)", [JSON.stringify({
    name: "Test Endpoint Hotel (test)", website: "https://endpoint-hotel.example.test", owner_id: ids.admin })]);
  await rpc(ids.staff, "public.set_external_ref('organization', $1, 'sheet:SCH-TST-101')", [org]);
  await rpc(ids.staff, "public.set_organization_business($1, 'capture_films', 'prospect', $2, NULL)", [org, ids.admin]);

  const record = (p) => asUser(db, INTEG, async () => {
    try {
      return { data: (await db.query("SELECT public.record_outreach_event($1::jsonb) AS r", [JSON.stringify(p)])).rows[0].r, error: null };
    } catch (e) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  });
  const sentAt = new Date(Date.now() - 86400e3).toISOString();
  const body = parseBody({ events: [
    { event: "sent", message_id: "m1", thread_id: "t1", occurred_at: sentAt, prospect_ref: "SCH-TST-101", subject: "Film for your hotel (test)" },
    { event: "sent", message_id: "m1", thread_id: "t1", prospect_ref: "SCH-TST-101" },
    { event: "replied", message_id: "m2", thread_id: "t1", counterpart_email: "gm@endpoint-hotel.example.test", from_name: "Test GM" },
    { event: "replied", message_id: "m3", thread_id: "t-unknown", counterpart_email: "x@nowhere.example.test" },
    { event: "opened", message_id: "m4" },
    { event: "sent", message_id: "m5", thread_id: "t5", lead_id: "00000000-0000-4000-8000-000000000999" },
  ] });
  const results = await processEvents(body.events, record);
  assert.deepEqual(results.map((r) => r.status), ["created", "duplicate", "created", "unmatched", "rejected", "unmatched"]);
  assert.match(results[0].lead_reference, /^LD-\d{4}-\d{4}$/);
  assert.equal(results[0].lead_created, true);
  assert.match(results[2].task_reference, /^ACT-/);
  // The audit log names the integration account, and nothing was written for the unmatched or rejected events.
  const audit = (await db.query(`SELECT count(*)::int n FROM public.audit_logs WHERE action = 'outreach.recorded' AND actor_id = $1`, [INTEG])).rows[0].n;
  assert.equal(audit, 2);
  assert.equal((await db.query(`SELECT count(*)::int n FROM public.activities WHERE external_ref LIKE 'gmail:%'`)).rows[0].n, 2);
  // A client account cannot record events.
  const asClient = await asUser(db, ids.c1, async () => {
    try { await db.query("SELECT public.record_outreach_event($1::jsonb)", [JSON.stringify({ event: "bounced", message_id: "m9" })]); return null; }
    catch (e) { return e.code; }
  });
  assert.equal(asClient, "42501");
});

test("the route fails closed, uses the anon key with the integration account, and never the service role", () => {
  const src = readFileSync(new URL("../app/api/integrations/outreach-events/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /SERVICE_ROLE|createAdminClient|supabase\/admin/);
  assert.match(src, /NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  assert.match(src, /secret\.length < 32/);
  assert.match(src, /bearerMatches\(/);
  assert.match(src, /signOut\(\{ scope: "local" \}\)/);
  assert.match(src, /record_outreach_event/);
  assert.doesNotMatch(src, /\.from\("(activities|sales_leads|organizations)"\)\.(insert|update|upsert|delete)/);
});
