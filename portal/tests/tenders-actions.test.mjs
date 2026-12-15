// Server actions for tenders (lib/actions/tenders.ts), run for real against the migrations
// in PGlite, with an in-memory storage bucket. Checks the application-level role gate
// (finance, clients and signed-out callers refused; administrator-only steps), editing
// rights, validation messages, duplicates, the upload path (first-byte checks, macro
// rejection, SHA-256, object removed on failure), downloads (recorded, 60 s, attachment,
// only after the role check), "Plan follow-ups", and that nothing outside tenders changes.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { register } from "node:module";
register("./helpers/tenders-loader.mjs", import.meta.url);

import { createDb, seed } from "./helpers/db.mjs";
import { __setDb, __setUser } from "./helpers/bizdev-supabase-stub.mjs";
import { __put, __reset, calls, store } from "./helpers/stub-tender-storage.mjs";

const T = await import("../lib/actions/tenders.ts");
const O = await import("../lib/actions/organisations.ts");
const FIN = "00000000-0000-0000-0000-0000000000f1";
const STAFF2 = "00000000-0000-0000-0000-0000000000b2";
const BUCKET = "tender-documents";
const DEADLINE = "2027-06-30T10:00";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test'), ('${STAFF2}', 'staff2@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${STAFF2}';
  `);
  __setDb(db);
  __setUser(ids.staff);
  __reset();
  const org = await O.saveOrganisation(null, { name: `Kampala Arts Trust ${Math.random().toString(36).slice(2, 6)}` }, true);
  assert.ok(org.id, org.error);
  return { db, ids: { ...ids, finance: FIN, staff2: STAFF2 }, org: org.id };
}
const row = async (db, id) => (await db.query("SELECT * FROM public.tenders WHERE id = $1", [id])).rows[0];
const count = async (db, t) => (await db.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;
async function quick(org, extra = {}) {
  const r = await T.createTender({ tender_type: "rfq", title: `Photography RFQ ${Math.random().toString(36).slice(2, 6)}`,
    organization_id: org, source: "email_invitation", lead_business: "capture_films", submission_deadline_at: DEADLINE, ...extra }, true);
  assert.ok(r.id, r.error);
  return r.id;
}

// ── tiny zip writer (stored entries) for Office fixtures ────────────────────────────────────────
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text), nameB = Buffer.from(name), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameB.length, 26);
    parts.push(local, nameB, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameB.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}
const CT = '<?xml version="1.0"?><Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const DOCX = zip({ "[Content_Types].xml": CT, "word/document.xml": "<w:document/>" });
const DOCM = zip({ "[Content_Types].xml": CT.replace("document.main", "document.macroEnabled.main"), "word/document.xml": "<w:document/>" });
const VBA = zip({ "[Content_Types].xml": CT, "word/document.xml": "<w:document/>", "word/vbaProject.bin": "x" });
const PDF = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"));
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

async function upload(tender, bytes, file, meta) {
  const prep = await T.prepareTenderUpload(tender, file, meta);
  if (!prep.upload) return prep;
  __put(BUCKET, prep.upload.path, bytes);
  return { prep, reg: await T.registerTenderUpload(tender, { path: prep.upload.path, documentId: prep.upload.documentId, name: file.name, type: file.type }, meta) };
}

test("finance, clients and signed-out callers are refused by every tender action, get no URL, and nothing is written", async () => {
  const { db, ids, org } = await setup();
  const id = await quick(org);
  const before = { t: await count(db, "tenders"), h: await count(db, "tender_history"), a: await count(db, "audit_logs") };
  calls.length = 0;
  const forbidden = "You do not have permission to do this.";
  for (const who of [ids.finance, ids.c1, null]) {
    __setUser(who);
    const results = [
      await T.createTender({ tender_type: "rfq", title: "Sneaky", organization_id: org, source: "other", lead_business: "academy" }, true),
      await T.updateTender(id, { title: "Changed" }), await T.setTenderBusinesses(id, []), await T.setTenderTeam(id, []),
      await T.assignTenderOwner(id, ids.staff), await T.rateTender(id, {}), await T.recommendTender(id, "bid", "Looks good"),
      await T.decideTender(id, "bid", null, "Yes we bid"), await T.moveTender(id, "screening"), await T.approveTender(id),
      await T.recordSubmission(id, {}), await T.recordOutcome(id, {}), await T.reopenTender(id, "A long enough reason"),
      await T.archiveTender(id, "A long enough reason"), await T.restoreTender(id, "A long enough reason"),
      await T.saveRequirement(null, id, {}), await T.prepareTenderUpload(id, { name: "a.pdf", size: 10, type: "application/pdf" }, {}),
      await T.registerTenderUpload(id, { path: "x", documentId: id, name: "a.pdf", type: "application/pdf" }, {}),
      await T.addTenderLink(id, {}), await T.markSubmittedCopy(id, true), await T.archiveTenderDocument(id, "Wrong file"),
      await T.attachLibraryDocument(id, id), await T.documentDownloadUrl("tender", id), await T.documentDownloadUrl("library", id),
      await T.prepareLibraryUpload({ name: "a.pdf", size: 10, type: "application/pdf" }),
      await T.registerLibraryUpload({ path: "x", documentId: id, name: "a.pdf", type: "application/pdf" }, {}),
      await T.updateLibraryDocument(id, { title: "x" }), await T.archiveLibraryDocument(id, "Old file"),
      await T.planTenderFollowUps(id, [{ subject: "Call", due_on: "2027-01-01" }]),
    ];
    for (const r of results) assert.equal(r.error, forbidden);
    assert.equal(await T.tenderAttentionCount(), 0);
  }
  assert.equal(calls.length, 0, "no storage call before the role check");
  assert.deepEqual({ t: await count(db, "tenders"), h: await count(db, "tender_history"), a: await count(db, "audit_logs") }, before);
});

test("create: validation, Kampala deadline, duplicate list then confirm, issuer reference always refused", async () => {
  const { db, ids, org } = await setup();
  assert.match((await T.createTender({ tender_type: "rfq", title: "No issuer", source: "other", lead_business: "academy" })).error, /issuing organisation/);
  assert.match((await T.createTender({ tender_type: "rfq", title: "No business", organization_id: org, source: "other" })).error, /lead business/);
  assert.match((await T.createTender({ tender_type: "rfq", title: "Insecure", organization_id: org, source: "other", lead_business: "academy",
    source_url: "http://example.test" })).error, /https/);
  assert.match((await T.createTender({ tender_type: "rfq", title: "Half value", organization_id: org, source: "other", lead_business: "academy",
    estimated_value: "5000000" })).error, /with its currency/);
  const r = await T.createTender({ tender_type: "rfq", title: "Annual report printing", organization_id: org, source: "newspaper",
    lead_business: "creative_hub", issuer_reference: "KAT/01", submission_deadline_at: "2027-03-01T10:00", estimated_value: "4,500,000",
    estimated_currency: "UGX" });
  assert.ok(r.id, r.error);
  const t = await row(db, r.id);
  assert.equal(t.submission_deadline_at.toISOString(), "2027-03-01T07:00:00.000Z", "10:00 Kampala");
  assert.equal(Number(t.estimated_value), 4500000);
  assert.equal(t.value_basis, "our_estimate");
  assert.equal(t.owner_id, ids.staff);
  const dup = await T.createTender({ tender_type: "rfq", title: "Annual Report Printing", organization_id: org, source: "other", lead_business: "creative_hub" });
  assert.match(dup.error, /already recorded/);
  assert.equal(dup.duplicates.length, 1);
  assert.equal(dup.duplicates[0].id, r.id);
  assert.ok((await T.createTender({ tender_type: "rfq", title: "Annual Report Printing", organization_id: org, source: "other", lead_business: "creative_hub" }, true)).id);
  assert.match((await T.createTender({ tender_type: "rfq", title: "Different", organization_id: org, source: "other", lead_business: "academy",
    issuer_reference: "kat/01" }, true)).error, /same reference already exists/);
  assert.equal(await count(db, "organization_businesses"), 0, "no relationship is created");
});

test("editing rights: a non-member staff member is refused; a team member edits; admin-only steps refused for staff", async () => {
  const { ids, org } = await setup();
  const id = await quick(org);
  __setUser(ids.staff2);
  assert.match((await T.updateTender(id, { description: "Mine now" })).error, /owner, its team or an administrator/);
  assert.match((await T.moveTender(id, "screening")).error, /owner, its team or an administrator/);
  __setUser(ids.staff);
  assert.ok((await T.setTenderTeam(id, [{ profile_id: ids.staff2, team_role: "technical" }])).success);
  __setUser(ids.staff2);
  assert.ok((await T.updateTender(id, { description: "Two days of event coverage." })).success);
  assert.match((await T.setTenderTeam(id, [])).error, /Only the owner or an administrator/);
  for (const r of [await T.decideTender(id, "bid", null, "Go ahead"), await T.approveTender(id), await T.reopenTender(id, "Long enough reason"),
    await T.archiveTender(id, "Long enough reason"), await T.archiveTenderDocument(id, "Wrong file"),
    await T.prepareLibraryUpload({ name: "a.pdf", size: 10, type: "application/pdf" })]) {
    assert.equal(r.error, "Only an administrator can do this.");
  }
});

test("lifecycle through the actions with one administrator: moves, assessment, self-decision, approval, submission, outcome", async () => {
  const { db, ids, org } = await setup();
  __setUser(ids.admin);
  const id = await quick(org);
  assert.match((await T.moveTender(id, "dismissed", { reason: "not_our_services" })).error, /note/);
  assert.ok((await T.moveTender(id, "screening")).success);
  assert.ok((await T.moveTender(id, "assessing")).success);
  const all = Object.fromEntries(["services_match", "eligibility", "mandatory_documents_available", "deadline_feasible"].map((k) => [k, { rating: "pass" }]));
  for (const k of ["relevant_experience", "technical_capacity", "financial_capacity", "delivery_capacity", "commercial_attractiveness", "risk"]) all[k] = { rating: "strong" };
  assert.match((await T.rateTender(id, { services_match: { rating: "strong" } })).error, /Choose a rating/);
  assert.equal((await T.rateTender(id, all)).band, "favourable");
  assert.match((await T.recommendTender(id, "bid", "ok")).error, /at least 5/);
  assert.ok((await T.recommendTender(id, "bid", "Strong portfolio fit.")).success);
  assert.ok((await T.moveTender(id, "decision_pending")).success);
  assert.match((await T.moveTender(id, "preparing")).error, /administrator records the bid decision/);
  assert.match((await T.decideTender(id, "no_bid", null, "Not this time")).error, /main reason/);
  assert.ok((await T.decideTender(id, "bid", null, "Worth bidding.")).success);
  assert.equal((await row(db, id)).decided_by_owner, true);
  const req = await T.saveRequirement(null, id, { category: "security_or_bond", description: "Bid security 2%", mandatory: true });
  assert.ok(req.id, req.error);
  assert.match((await T.saveRequirement(req.id, id, { status: "waived" })).error, /Explain why/);
  assert.ok((await T.saveRequirement(req.id, id, { status: "waived", status_note: "Issuer confirmed no security needed" })).success);
  const up = await upload(id, PDF, { name: "Technical proposal.pdf", size: PDF.length, type: "application/pdf" },
    { category: "technical_submission", title: "Technical proposal", is_submitted_copy: true });
  assert.ok(up.reg.id, up.reg.error);
  assert.ok((await T.updateTender(id, { bid_value: "12,500", bid_currency: "USD" })).success);
  assert.ok((await T.moveTender(id, "internal_review")).success);
  assert.ok((await T.approveTender(id, "Checked.")).success);
  assert.equal((await row(db, id)).approved_by_owner, true);
  assert.match((await T.recordSubmission(id, { submission_method: "email" })).error, /confirmation/);
  assert.match((await T.recordSubmission(id, { submission_method: "email", submitted_at: "2099-01-01T10:00" })).error, /future/);
  assert.ok((await T.recordSubmission(id, { submission_method: "email", submission_confirmation: "Email receipt 7781" })).success);
  assert.match((await T.markSubmittedCopy(up.reg.id, false)).error, /submitted copies cannot change/);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
  assert.match((await T.recordOutcome(id, { outcome: "awarded", outcome_on: today })).error, /reason we won/);
  const before = { p: await count(db, "projects"), i: await count(db, "invoices"), o: await count(db, "opportunities"), ob: await count(db, "organization_businesses") };
  assert.ok((await T.recordOutcome(id, { outcome: "awarded", outcome_on: today, win_factors: ["quality"], awarded_value: "12500", awarded_currency: "USD" })).success);
  assert.deepEqual({ p: await count(db, "projects"), i: await count(db, "invoices"), o: await count(db, "opportunities"), ob: await count(db, "organization_businesses") }, before);
  assert.equal((await T.reopenTender(id, "Award challenged and re-evaluated")).status, "submitted");
});

test("uploads: first bytes checked, macro Office refused, object removed on failure, SHA-256 stored, 60 s download recorded", async () => {
  const { db, ids, org } = await setup();
  const id = await quick(org);
  const meta = { category: "supporting", title: "Company profile" };
  // Declared checks happen before any URL is issued.
  assert.match((await T.prepareTenderUpload(id, { name: "a.exe", size: 10, type: "application/x-msdownload" }, meta)).error, /PDF, Word/);
  assert.match((await T.prepareTenderUpload(id, { name: "a.docm", size: 10, type: "application/vnd.ms-word.document.macroEnabled.12" }, meta)).error, /PDF, Word/);
  assert.match((await T.prepareTenderUpload(id, { name: "a.pdf", size: 21 * 1024 * 1024, type: "application/pdf" }, meta)).error, /20 MB/);
  assert.match((await T.prepareTenderUpload(id, { name: "a.png", size: 10, type: "application/pdf" }, meta)).error, /does not match/);
  assert.equal(calls.filter((c) => c.op === "signedUpload").length, 0);
  // Disguised file: declared PDF, bytes are not.
  const fake = await upload(id, new Uint8Array(Buffer.from("MZ not a pdf")), { name: "profile.pdf", size: 12, type: "application/pdf" }, meta);
  assert.match(fake.reg.error, /not a valid PDF/);
  assert.equal(store.has(`${BUCKET}/${fake.prep.upload.path}`), false, "rejected object removed");
  for (const bytes of [DOCM, VBA]) {
    const r = await upload(id, bytes, { name: "profile.docx", size: bytes.length, type: DOCX_MIME }, meta);
    assert.match(r.reg.error, /macros/);
    assert.equal(store.has(`${BUCKET}/${r.prep.upload.path}`), false);
  }
  const notWord = await upload(id, zip({ "[Content_Types].xml": "<Types/>", "xl/workbook.xml": "<w/>" }), { name: "profile.docx", size: 100, type: DOCX_MIME }, meta);
  assert.match(notWord.reg.error, /not the Office type/);
  // A good Word file.
  const ok = await upload(id, DOCX, { name: "Company Profile (2026).docx", size: DOCX.length, type: DOCX_MIME }, meta);
  assert.ok(ok.reg.id, ok.reg.error);
  assert.match(ok.prep.upload.path, new RegExp(`^${id}/${ok.prep.upload.documentId}/Company-Profile-2026.docx$`));
  const d = (await db.query("SELECT * FROM public.tender_documents WHERE id = $1", [ok.reg.id])).rows[0];
  assert.equal(d.sha256, createHash("sha256").update(DOCX).digest("hex"));
  assert.equal(Number(d.size_bytes), DOCX.length);
  // Path tampering is refused.
  const other = await quick(org, { title: "Other tender" });
  assert.match((await T.registerTenderUpload(other, { path: ok.prep.upload.path, documentId: ok.prep.upload.documentId, name: "x.docx", type: DOCX_MIME }, meta)).error, /Invalid upload/);
  // RPC failure removes the object (unknown requirement on this tender).
  const bad = await upload(id, PDF, { name: "x.pdf", size: PDF.length, type: "application/pdf" }, { ...meta, requirement_id: crypto.randomUUID() });
  assert.ok(bad.reg.error);
  assert.equal(store.has(`${BUCKET}/${bad.prep.upload.path}`), false, "object removed when the database refuses");
  // Download: recorded, 60 seconds, attachment name.
  const before = (await db.query("SELECT count(*)::int n FROM public.audit_logs WHERE action = 'tender.document_downloaded'")).rows[0].n;
  const dl = await T.documentDownloadUrl("tender", ok.reg.id);
  assert.match(dl.url, /expires=60$/);
  const sig = calls.filter((c) => c.op === "signedUrl").at(-1);
  assert.equal(sig.expiresIn, 60);
  assert.equal(sig.download, "Company Profile (2026).docx");
  assert.equal((await db.query("SELECT count(*)::int n FROM public.audit_logs WHERE action = 'tender.document_downloaded'")).rows[0].n, before + 1);
  // Links: https only, never fetched.
  assert.match((await T.addTenderLink(id, { category: "notice", title: "Notice", external_url: "http://example.test" })).error, /https/);
  assert.ok((await T.addTenderLink(id, { category: "notice", title: "Notice on portal", external_url: "https://portal.example.test/n/1" })).id);
  assert.match((await T.documentDownloadUrl("tender", (await db.query("SELECT id FROM public.tender_documents WHERE external_url IS NOT NULL")).rows[0].id)).error, /no stored file/i);
  // Staff cannot archive; admin can.
  assert.equal((await T.archiveTenderDocument(ok.reg.id, "Wrong upload")).error, "Only an administrator can do this.");
  __setUser(ids.admin);
  assert.ok((await T.archiveTenderDocument(ok.reg.id, "Wrong upload")).success);
  assert.equal(store.has(`${BUCKET}/${ok.prep.upload.path}`), true, "archiving keeps the file");
});

test("library: admin uploads and versions with optional dates; staff attach and download; type checks apply", async () => {
  const { db, ids, org } = await setup();
  __setUser(ids.admin);
  const prep = await T.prepareLibraryUpload({ name: "tax clearance.pdf", size: PDF.length, type: "application/pdf" });
  assert.match(prep.upload.path, /^library\/[0-9a-f-]{36}\/tax-clearance\.pdf$/);
  __put(BUCKET, prep.upload.path, PDF);
  assert.match((await T.registerLibraryUpload({ ...prep.upload, name: "tax clearance.pdf", type: "application/pdf" },
    { doc_type: "tax_clearance", title: "Tax clearance", issued_on: "2026-06-01", expires_on: "2026-05-01" })).error, /after the issue date/);
  assert.equal(store.has(`${BUCKET}/${prep.upload.path}`), true, "validation failure before reading keeps nothing registered");
  const lib = await T.registerLibraryUpload({ ...prep.upload, name: "tax clearance.pdf", type: "application/pdf" },
    { doc_type: "tax_clearance", title: "Tax clearance 2026", business: "group", expires_on: "2027-01-31" });
  assert.ok(lib.id, lib.error);
  const prep2 = await T.prepareLibraryUpload({ name: "tc 2027.pdf", size: PDF.length, type: "application/pdf" });
  __put(BUCKET, prep2.upload.path, PDF);
  const v2 = await T.registerLibraryUpload({ ...prep2.upload, name: "tc 2027.pdf", type: "application/pdf" }, { version_of: lib.id, title: "Tax clearance 2027" });
  assert.ok(v2.id, v2.error);
  const rows = (await db.query("SELECT version_no, doc_type, business, superseded_by FROM public.company_documents ORDER BY version_no")).rows;
  assert.deepEqual(rows.map((r) => [r.version_no, r.doc_type, r.business]), [[1, "tax_clearance", null], [2, "tax_clearance", null]]);
  assert.equal(rows[0].superseded_by, v2.id);
  assert.ok((await T.updateLibraryDocument(v2.id, { expires_on: "2028-01-31" })).success);
  __setUser(ids.staff);
  const id = await quick(org);
  assert.match((await T.attachLibraryDocument(id, lib.id)).error, /current version/);
  assert.ok((await T.attachLibraryDocument(id, v2.id)).id);
  assert.ok((await T.documentDownloadUrl("library", v2.id)).url);
  assert.equal((await T.updateLibraryDocument(v2.id, { title: "Mine" })).error, "Only an administrator can do this.");
});

test("Plan follow-ups: creates only the ticked items as Phase 4 follow-ups owned by the tender owner and linked to it", async () => {
  const { db, ids, org } = await setup();
  const id = await quick(org);
  assert.match((await T.planTenderFollowUps(id, [])).error, /Tick at least one/);
  assert.match((await T.planTenderFollowUps(id, [{ subject: "Old", due_on: "2020-01-01" }])).error, /past/);
  const r = await T.planTenderFollowUps(id, [
    { subject: "Submit clarification questions", kind: "task", due_on: "2027-06-20" },
    { subject: "Submit the bid", kind: "task", due_on: "2027-06-29", due_time: "09:00" },
  ]);
  assert.equal(r.count, 2, r.error);
  const acts = (await db.query(`SELECT a.owner_id, a.organization_id, a.business, l.tender_id FROM public.activities a
    JOIN public.activity_links l ON l.activity_id = a.id AND l.removed_at IS NULL ORDER BY a.due_on`)).rows;
  assert.equal(acts.length, 2);
  for (const a of acts) assert.deepEqual([a.owner_id, a.organization_id, a.business, a.tender_id], [ids.staff, org, "capture_films", id]);
  assert.equal(await T.tenderAttentionCount(), 0, "deadline more than 7 days away");
});
