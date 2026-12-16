// Server actions for proposals (lib/actions/proposals.ts), run for real against the migrations
// in PGlite with an in-memory storage bucket. Checks the application-level role gate (finance,
// clients and signed-out callers refused; administrator-only steps), validation messages, the
// full flow through to the handover (draft records only, no account created, the relationship
// untouched, "link needed" explained), the reopen message, the signed-copy upload (PDF bytes
// checked, SHA-256, removed on failure, 60-second attachment download, finance allowed only
// for an accepted proposal), and the navigation count. Fictional data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { register } from "node:module";
register("./helpers/tenders-loader.mjs", import.meta.url);

import { createDb, seed } from "./helpers/db.mjs";
import { __setDb, __setUser } from "./helpers/bizdev-supabase-stub.mjs";
import { __put, __reset, calls, store } from "./helpers/stub-tender-storage.mjs";

const P = await import("../lib/actions/proposals.ts");
const O = await import("../lib/actions/organisations.ts");
const PL = await import("../lib/actions/pipeline.ts");
const FIN = "00000000-0000-0000-0000-0000000000f1";
const BUCKET = "proposal-documents";
const rand = () => Math.random().toString(36).slice(2, 7);
const kampalaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const VALID = addDays(kampalaToday(), 30);

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
  `);
  __setDb(db);
  __setUser(ids.staff);
  __reset();
  const org = await O.saveOrganisation(null, { name: `Nile Water Board ${rand()} (DEV test)` }, true);
  assert.ok(org.id, org.error);
  // A qualified lead converted to an opportunity, through the real functions as staff.
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ids.staff}', false);`);
  const lead = (await db.query("SELECT public.save_sales_lead(NULL, $1::jsonb, true) AS id", [JSON.stringify({
    title: "Billing system", source: "referral", organization_id: org.id, owner_id: ids.staff,
    needs: "A billing and customer system for water connections.", next_action: "Call", next_action_on: "2027-01-10",
    decision_date: "2027-02-28", businesses: [{ business: "concepts_hub", is_primary: true }] })])).rows[0].id;
  await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [lead, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
  await db.query("SELECT public.set_sales_lead_status($1, 'qualified', NULL, NULL)", [lead]);
  const [o] = (await db.query("SELECT public.create_opportunities_from_lead($1, $2::jsonb) AS r",
    [lead, JSON.stringify([{ business: "concepts_hub", owner_id: ids.staff }])])).rows[0].r;
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");
  return { db, ids: { ...ids, finance: FIN }, org: org.id, opp: o.id };
}
const row = async (db, id) => (await db.query("SELECT * FROM public.proposals WHERE id = $1", [id])).rows[0];
const count = async (db, t, where = "true") => (await db.query(`SELECT count(*)::int AS n FROM public.${t} WHERE ${where}`)).rows[0].n;
const LINES = [
  { section: "Build", description: "Billing system build", quantity: 1, unit: "project", unit_price: "30,000,000" },
  { section: "Support", description: "Training sessions", quantity: 3, unit: "sessions", unit_price: 500000 },
  { description: "Early commitment discount", unit_price: -1000000 },
];

async function draft(ctx) {
  __setUser(ctx.ids.staff);
  const r = await P.createProposal({ opportunity_id: ctx.opp, doc_type: "proposal", valid_until: VALID, summary: "Billing system (DEV test)." });
  assert.ok(r.id, r.error);
  const l = await P.saveProposalLines(r.id, LINES);
  assert.ok(l.success, l.error);
  return r.id;
}
async function accepted(ctx) {
  const id = await draft(ctx);
  __setUser(ctx.ids.admin);
  assert.ok((await P.approveProposal(id)).success);
  __setUser(ctx.ids.staff);
  assert.ok((await P.recordProposalSent(id, { channel: "email", sent_to: "procurement@board.example" })).success);
  const a = await P.recordProposalResponse(id, { outcome: "accepted", accepted_by_name: "Grace Test" });
  assert.ok(a.success, a.error);
  return id;
}

test("role gate: signed out, clients and finance cannot use any write action", async () => {
  const ctx = await setup();
  const id = await draft(ctx);
  for (const who of [null, ctx.ids.c1, ctx.ids.finance]) {
    __setUser(who);
    for (const r of [
      await P.createProposal({ opportunity_id: ctx.opp }),
      await P.saveProposal(id, { title: "Changed title" }),
      await P.saveProposalLines(id, LINES),
      await P.submitProposal(id),
      await P.approveProposal(id),
      await P.recordProposalSent(id, { channel: "email" }),
      await P.withdrawProposal(id, "error"),
      await P.startDeliveryFromProposal(id, ctx.ids.c1, { create_project: "on" }),
      await P.prepareSignedCopyUpload(id, { name: "x.pdf", size: 10, type: "application/pdf" }),
      await P.setBookingOpportunity("11111111-1111-4111-8111-111111111111", null),
    ]) assert.equal(r.error, "You do not have permission to do this.", String(who));
    assert.equal(await P.proposalAttentionCount(), 0);
  }
  __setUser(ctx.ids.staff);
  for (const r of [await P.approveProposal(id), await P.returnProposal(id, "Check it"), await P.archiveProposal(id, "Duplicate"),
    await P.revokeProposalAcceptance(id, "Mistaken acceptance"), await P.startDeliveryFromProposal(id, ctx.ids.c1, { create_project: "on" })]) {
    assert.equal(r.error, "Only an administrator can do this.");
  }
  assert.equal(calls.length, 0, "no storage call was made for a refused caller");
});

test("flow: validation messages, approval, revision, response, totals frozen by the database", async () => {
  const ctx = await setup();
  __setUser(ctx.ids.staff);
  assert.match((await P.createProposal({})).error, /opportunity or tender/);
  const id = await draft(ctx);
  assert.match((await P.saveProposalLines(id, [{ description: "Bad", unit_price: -5, kind: "charge" }])).error, /discount/);
  assert.match((await P.saveProposal(id, { tax_rate: 18, tax_label: "" })).error, /Name the tax/);
  assert.ok((await P.saveProposal(id, { tax_rate: 18, tax_label: "VAT 18%" })).success);
  assert.ok((await P.submitProposal(id, "Ready")).success);
  assert.equal((await row(ctx.db, id)).status, "in_review");
  assert.match((await P.saveProposal(id, { title: "Changed title" })).error, /Only a draft/);
  __setUser(ctx.ids.admin);
  assert.match((await P.returnProposal(id, "no")).error, /at least 5/);
  assert.ok((await P.approveProposal(id, "Checked")).success);
  const v1 = (await ctx.db.query("SELECT * FROM public.proposal_versions WHERE proposal_id = $1", [id])).rows[0];
  assert.equal(v1.total, "35990000.00", "(30,000,000 + 1,500,000 − 1,000,000) × 1.18");
  __setUser(ctx.ids.staff);
  assert.match((await P.recordProposalSent(id, {})).error, /how the proposal was sent/);
  assert.ok((await P.recordProposalSent(id, { channel: "hand_delivery" })).success);
  const rev = await P.reviseProposal(id, "Fewer sessions");
  assert.equal(rev.version, 2);
  assert.ok((await P.withdrawProposal(id, "superseded")).success);
  assert.equal((await row(ctx.db, id)).status, "withdrawn");
  assert.match((await P.recordProposalResponse(id, { outcome: "accepted", accepted_by_name: "Grace" })).error, /sent|closed/i);
});

test("an expired price needs a note to accept; the message says so", async () => {
  const ctx = await setup();
  const id = await draft(ctx);
  __setUser(ctx.ids.admin);
  await P.approveProposal(id);
  __setUser(ctx.ids.staff);
  await P.recordProposalSent(id, { channel: "email" });
  await ctx.db.exec("ALTER TABLE public.proposal_versions DISABLE TRIGGER proposal_versions_guard");
  await ctx.db.query("UPDATE public.proposal_versions SET valid_until = $2 WHERE proposal_id = $1", [id, addDays(kampalaToday(), -3)]);
  await ctx.db.exec("ALTER TABLE public.proposal_versions ENABLE TRIGGER proposal_versions_guard");
  const r = await P.recordProposalResponse(id, { outcome: "accepted", accepted_by_name: "Grace Test" });
  assert.equal(r.expiredNeedsNote, true);
  assert.match(r.error, /expired/);
  assert.ok((await P.recordProposalResponse(id, { outcome: "accepted", accepted_by_name: "Grace Test", note: "Client confirmed by phone." })).success);
});

test("handover: link needed explained, draft records only, no account, relationship untouched, reopen refused", async () => {
  const ctx = await setup();
  const id = await accepted(ctx);
  const before = { users: await count(ctx.db, "profiles"), rel: (await ctx.db.query("SELECT * FROM public.organization_businesses ORDER BY 1, 2")).rows };
  const authUsers = (await ctx.db.query("SELECT count(*)::int n FROM auth.users")).rows[0].n;
  __setUser(ctx.ids.admin);
  assert.match((await P.startDeliveryFromProposal(id, ctx.ids.c1, {})).error, /at least one/);
  const need = await P.startDeliveryFromProposal(id, ctx.ids.c1, { create_project: "on" });
  assert.equal(need.linkNeeded, true);
  assert.match(need.error, /Tick the box/);
  assert.match((await P.startDeliveryFromProposal(id, ctx.ids.staff, { create_project: "on" })).error, /existing, active client/);
  const r = await P.startDeliveryFromProposal(id, ctx.ids.c1, { create_project: "on", create_invoice: "on", link_organization: "on",
    project_target_date: "2027-06-30", invoice_due_date: "2027-02-15" });
  assert.ok(r.success, r.error);
  assert.ok(r.created.project_id && r.created.invoice_id);
  assert.equal(r.created.agreement_id, undefined);
  const inv = (await ctx.db.query("SELECT status FROM public.invoices WHERE id = $1", [r.created.invoice_id])).rows[0];
  assert.equal(inv.status, "draft");
  assert.equal((await ctx.db.query("SELECT count(*)::int n FROM auth.users")).rows[0].n, authUsers, "no account created");
  assert.equal(await count(ctx.db, "profiles"), before.users);
  assert.deepEqual((await ctx.db.query("SELECT * FROM public.organization_businesses ORDER BY 1, 2")).rows, before.rel);
  // An agreement may follow later; a second project may not.
  assert.match((await P.startDeliveryFromProposal(id, ctx.ids.c1, { create_project: "on" })).error, /already/);
  const later = await P.startDeliveryFromProposal(id, ctx.ids.c1, { create_agreement: "on", agreement_start_date: "2027-03-01", billing_cycle: "quarterly" });
  assert.ok(later.created?.agreement_id, later.error);
  // Phase 3's reopen now explains why it is refused.
  const reopen = await PL.reopenOpportunity(ctx.opp, { stage: "negotiation", reason: "Client changed their mind" });
  assert.ok(reopen.error);
  assert.match((await P.revokeProposalAcceptance(id, "Recorded by mistake")).error, /acceptance stands/);
});

test("signed copy: PDF checked by bytes, stored under the proposal, removed on failure; finance downloads the accepted copy", async () => {
  const ctx = await setup();
  const id = await draft(ctx);
  __setUser(ctx.ids.staff);
  assert.match((await P.prepareSignedCopyUpload(id, { name: "s.pdf", size: 100, type: "application/pdf" })).error, /accepted/);
  const acc = await accepted(ctx);
  assert.match((await P.prepareSignedCopyUpload(acc, { name: "s.docx", size: 100, type: "application/msword" })).error, /PDF/);
  assert.match((await P.prepareSignedCopyUpload(acc, { name: "s.pdf", size: 11 * 1024 * 1024, type: "application/pdf" })).error, /10 MB/);
  // A fake PDF (wrong bytes) is removed and not recorded.
  const bad = await P.prepareSignedCopyUpload(acc, { name: "Signed acceptance.pdf", size: 20, type: "application/pdf" });
  assert.ok(bad.upload, bad.error);
  assert.match(bad.upload.path, new RegExp(`^${acc}/[0-9a-f-]{36}-Signed-acceptance\\.pdf$`));
  __put(BUCKET, bad.upload.path, new TextEncoder().encode("MZ not really a pdf"));
  assert.ok((await P.registerSignedCopy(acc, { path: bad.upload.path, name: "Signed acceptance.pdf" })).error);
  assert.equal(store.has(`${BUCKET}/${bad.upload.path}`), false, "rejected object removed");
  assert.equal((await row(ctx.db, acc)).signed_copy_path, null);
  // Another proposal's folder is refused.
  assert.equal((await P.registerSignedCopy(acc, { path: `${id}/${crypto.randomUUID()}-x.pdf`, name: "x.pdf" })).error, "Invalid upload.");
  const good = await P.prepareSignedCopyUpload(acc, { name: "signed.pdf", size: 30, type: "application/pdf" });
  const bytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n");
  __put(BUCKET, good.upload.path, bytes);
  const reg = await P.registerSignedCopy(acc, { path: good.upload.path, name: "signed.pdf" });
  assert.ok(reg.success, reg.error);
  const r = await row(ctx.db, acc);
  assert.equal(r.signed_copy_sha256, createHash("sha256").update(bytes).digest("hex"));
  __setUser(ctx.ids.finance);
  const dl = await P.signedCopyDownloadUrl(acc);
  assert.ok(dl.url, dl.error);
  const signed = calls.filter((c) => c.op === "signedUrl").at(-1);
  assert.equal(signed.expiresIn, 60);
  assert.equal(signed.download, "signed.pdf");
  __setUser(ctx.ids.c1);
  assert.equal((await P.signedCopyDownloadUrl(acc)).error, "You do not have permission to do this.");
  const audits = (await ctx.db.query("SELECT count(*)::int n FROM public.audit_logs WHERE action = 'proposal.signed_copy_downloaded'")).rows[0].n;
  assert.equal(audits, 1);
});

test("navigation count and booking link through the actions", async () => {
  const ctx = await setup();
  const id = await draft(ctx);
  __setUser(ctx.ids.staff);
  await P.submitProposal(id);
  __setUser(ctx.ids.admin);
  assert.equal(await P.proposalAttentionCount(), 1);
  const booking = (await ctx.db.query("INSERT INTO public.bookings (client_id, type, title) VALUES ($1, 'custom_request', 'Launch (DEV test)') RETURNING id", [ctx.ids.c1])).rows[0].id;
  __setUser(ctx.ids.staff);
  assert.equal((await P.setBookingOpportunity(booking, "nope")).error, "Opportunity not found.");
  const l = await P.setBookingOpportunity(booking, ctx.opp);
  assert.ok(l.success, l.error);
  assert.ok((await P.setBookingOpportunity(booking, null)).success);
});
