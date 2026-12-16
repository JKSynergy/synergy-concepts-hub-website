// Prospect import (plan §2–§5): sheet mapping and the runner, on fictional rows in the sheet's format,
// then the runner against real Postgres (PGlite) through the audited functions, twice (idempotent).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb, seed, asUser } from "./helpers/db.mjs";
import { buildPlan, emailsOf, mapProspect, parseCsv, phonesOf, urlOf, SHEET_COLUMNS } from "../lib/outreach/prospects.ts";
import { runImport } from "../lib/outreach/import-run.ts";

const PROSPECTS = parseCsv(readFileSync(new URL("./fixtures/prospects-fictional.csv", import.meta.url), "utf8"));
const OUTREACH = parseCsv(readFileSync(new URL("./fixtures/outreach-fictional.csv", import.meta.url), "utf8"));
const OWNER = "00000000-0000-0000-0000-0000000000a1";

test("CSV parsing handles quotes, commas, CRLF and the sheet's 30 columns", () => {
  assert.equal(PROSPECTS.length, 6);
  for (const c of SHEET_COLUMNS) assert.ok(c in PROSPECTS[0], c);
  assert.equal(PROSPECTS[0].pitch_angle, 'Fictional pitch, "quoted" text, with commas.');
  assert.deepEqual(parseCsv('a,b\n"x\ny",2\n'), [{ a: "x\ny", b: "2" }]);
});

test("cells with several values, bare domains and junk are cleaned", () => {
  assert.deepEqual(emailsOf("Info@A.example.test; b@a.example.test / not-an-email"), ["info@a.example.test", "b@a.example.test"]);
  assert.deepEqual(phonesOf("+256 (0)417 111000, 0772 123456 or ext 12"), ["+256 (0)417 111000", "0772 123456"]);
  assert.equal(urlOf("example.test"), "https://example.test");
  assert.equal(urlOf("https://a.example.test/x | https://b.example.test"), "https://a.example.test/x");
  assert.equal(urlOf("not a site"), null);
});

test("a sheet row maps to the organisation fields in the plan", () => {
  const p = mapProspect(PROSPECTS[0], OWNER);
  assert.equal(p.external_ref, "sheet:SCH-HOT-901");
  assert.equal(p.business, "concepts_hub");
  assert.equal(p.priority, 5);
  assert.equal(p.payload.sector, "hospitality");
  assert.equal(p.payload.public_email, "info@lakeside-hotel.example.test");
  assert.equal(p.payload.public_phone, "+256 700 000 001");
  assert.deepEqual(p.payload.social_links, { facebook: "https://www.facebook.com/test-lakeside" });
  assert.equal(p.payload.lead_source, "research");
  assert.equal(p.payload.research_status, "researching");
  assert.equal(p.payload.owner_id, OWNER);
  assert.match(p.payload.description, /Other public emails: bookings@lakeside-hotel\.example\.test/);
  assert.match(p.payload.description, /Other public phones: \+256 700 000 002/);
  assert.match(p.payload.potential_needs, /^Fit: Website & systems; Photo & video\nPitch: /);
  assert.equal(mapProspect(PROSPECTS[4], OWNER).payload.sector, "finance");
  assert.match(mapProspect(PROSPECTS[3], OWNER).issues.join(), /website "not a site"/);
});

test("the plan groups rows, skips bad ids and orders outreach by time", () => {
  const plan = buildPlan(PROSPECTS, OUTREACH, OWNER);
  assert.deepEqual(plan.orgs.map((o) => o.prospect_id), ["SCH-HOT-901", "SCH-HOT-902", "SCH-HLT-901", "SCH-SAC-901"]);
  assert.deepEqual(plan.orgs[1].members, ["SCH-HOT-903"]);
  assert.match(plan.orgs[1].payload.description, /Also covers: Test Hill Resort Annex \(fictional\) \(SCH-HOT-903\)/);
  assert.match(plan.problems.join(), /BAD-1/);
  const annex = plan.outreach.find((o) => o.prospect_id === "SCH-HOT-903");
  assert.equal(annex.org_prospect_id, "SCH-HOT-902", "outreach to a group member is recorded on the group");
  assert.equal(annex.events[0].prospect_ref, "SCH-HOT-902");
  const clinic = plan.outreach.find((o) => o.prospect_id === "SCH-HLT-901");
  assert.deepEqual(clinic.events.map((e) => e.event), ["sent", "bounced"]);
  assert.equal(clinic.events[0].business, "creative_hub");
  assert.equal(clinic.events[0].source_detail, "Cold email, SCH Prospects 2027 (SCH-HLT-901), 16 Dec 2026");
  assert.match(plan.outreach.find((o) => o.prospect_id === "SCH-XXX-999").issues.join(), /not in the sheet/);
});

test("the runner imports through the audited functions, once, and a second run changes nothing", async () => {
  const db = await createDb();
  const ids = await seed(db);
  const adapter = {
    rpc: (fn, params) => asUser(db, ids.admin, async () => {
      const names = Object.keys(params);
      const sql = `SELECT public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) AS r`;
      try {
        const vals = names.map((n) => (params[n] !== null && typeof params[n] === "object" ? JSON.stringify(params[n]) : params[n]));
        return { data: (await db.query(sql, vals)).rows[0].r, error: null };
      } catch (e) {
        return { data: null, error: { code: e.code, message: e.message } };
      }
    }),
    orgByRef: (r) => asUser(db, ids.admin, async () => (await db.query("SELECT id FROM public.organizations WHERE external_ref = $1", [r])).rows[0]?.id ?? null),
    leadByRef: (r) => asUser(db, ids.admin, async () => (await db.query("SELECT id, reference FROM public.sales_leads WHERE external_ref = $1", [r])).rows[0] ?? null),
  };
  const plan = buildPlan(PROSPECTS, OUTREACH, ids.admin);

  const dry = await runImport(plan, adapter, { apply: false, ownerId: ids.admin });
  assert.equal(dry.orgs.created, 4);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.organizations")).rows[0].n, 0, "the dry run writes nothing");

  const r1 = await runImport(plan, adapter, { apply: true, ownerId: ids.admin });
  assert.deepEqual(r1.orgs, { created: 4, existing: 0, skipped: 0 });
  assert.deepEqual(r1.events, { created: 5, duplicate: 0, unmatched: 0, failed: 0 });
  assert.equal(r1.leads_created, 3, "one lead per contacted organisation; the annex email joins the group's lead");
  const leads = (await db.query("SELECT l.*, b.business FROM public.sales_leads l JOIN public.sales_lead_businesses b ON b.sales_lead_id = l.id ORDER BY external_ref")).rows;
  assert.deepEqual(leads.map((l) => [l.external_ref, l.business, l.status, l.owner_id === ids.admin, l.info_origin, l.source]), [
    ["sheet:SCH-HLT-901", "creative_hub", "awaiting_info", true, "ai_suggested", "direct_outreach"],
    ["sheet:SCH-HOT-901", "concepts_hub", "assessing", true, "ai_suggested", "direct_outreach"],
    ["sheet:SCH-HOT-902", "capture_films", "assessing", true, "ai_suggested", "direct_outreach"],
  ]);
  assert.equal(leads.find((l) => l.external_ref === "sheet:SCH-HOT-901").priority, 5);
  // The group has one open follow-up (the newest email); the bounced clinic has a fix-the-address task.
  const open = (await db.query(`SELECT a.subject, l.external_ref FROM public.activities a JOIN public.activity_links k ON k.activity_id = a.id
    JOIN public.sales_leads l ON l.id = k.sales_lead_id WHERE a.status = 'planned' ORDER BY l.external_ref`)).rows;
  assert.deepEqual(open.map((o) => o.external_ref), ["sheet:SCH-HLT-901", "sheet:SCH-HOT-901", "sheet:SCH-HOT-902"]);
  assert.equal(open[0].subject, "Find a working email address");
  assert.match(open[2].subject, /annex/);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.organization_contacts")).rows[0].n, 0, "no contacts for unnamed addresses");
  assert.equal((await db.query("SELECT count(*)::int n FROM public.opportunities")).rows[0].n, 0);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.organization_businesses WHERE relationship_status = 'prospect'")).rows[0].n, 4);
  assert.deepEqual(r1.writeback.map((w) => [w.prospect_id, Boolean(w.portal_org_id), w.portal_lead_reference ? "LD" : null, w.outreach_state]), [
    ["SCH-HOT-901", true, "LD", "sent"], ["SCH-HOT-902", true, "LD", "sent"], ["SCH-HOT-903", true, "LD", "sent"],
    ["SCH-HLT-901", true, "LD", "bounced"], ["SCH-SAC-901", true, null, "not_contacted"],
  ]);

  const counts = async () => (await db.query(`SELECT (SELECT count(*) FROM public.organizations) o, (SELECT count(*) FROM public.sales_leads) l,
    (SELECT count(*) FROM public.activities) a`)).rows[0];
  const before = await counts();
  const r2 = await runImport(plan, adapter, { apply: true, ownerId: ids.admin });
  assert.deepEqual(r2.orgs, { created: 0, existing: 4, skipped: 0 });
  assert.deepEqual(r2.events, { created: 0, duplicate: 5, unmatched: 0, failed: 0 });
  assert.deepEqual(await counts(), before);
});
