// The proposal move matrix and the totals preview checked against the database itself
// (migration 067's proposal_move_allowed, migration 068's proposal_compute_totals, which
// freezes the real figures at approval), on fixed and seeded-random lines.
import test from "node:test";
import assert from "node:assert/strict";
import { MOVES, STATUSES, TERMINAL, moveAllowed } from "../lib/proposals/vocab.ts";
import { computeTotals } from "../lib/proposals/totals.ts";
import { createDb, seed, asUser } from "./helpers/db.mjs";

const values = (list) => list.map((o) => o.value);

test("the move matrix matches proposal_move_allowed on every pair", async () => {
  const db = await createDb();
  const all = values(STATUSES);
  for (const from of all) {
    for (const to of all) {
      const r = await db.query("SELECT public.proposal_move_allowed($1, $2) AS ok", [from, to]);
      assert.equal(moveAllowed(from, to), r.rows[0].ok, `${from} → ${to}`);
    }
  }
  for (const t of TERMINAL) assert.deepEqual(MOVES[t], []);
});

test("totals preview equals the database calculation on fixed and random lines", async () => {
  const db = await createDb();
  const ids = await seed(db);
  const cases = [
    { lines: [{ quantity: 1, unit_price: 0.005 }, { quantity: 3, unit_price: 0.335 }], rate: 18 },
    { lines: [{ quantity: 7.5, unit_price: 1333.33 }, { quantity: 1, unit_price: -0.01 }], rate: 12.5 },
  ];
  let seedN = 7;
  const rnd = () => ((seedN = (seedN * 48271) % 2147483647) / 2147483647);
  for (let k = 0; k < 20; k++) {
    const lines = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => ({
      quantity: Math.round((0.25 + rnd() * 20) * 100) / 100, unit_price: Math.round(rnd() * 5_000_000 * 100) / 100,
    }));
    if (rnd() < 0.5) lines.push({ quantity: 1, unit_price: -Math.round(rnd() * 1000 * 100) / 100 });
    cases.push({ lines, rate: Math.round(rnd() * 3000) / 100 });
  }
  await asUser(db, ids.staff, async () => {
    const org = (await db.query("SELECT public.save_organization(NULL, $1::jsonb, true) AS id", [JSON.stringify({ name: "Totals Test Ltd (DEV test)" })])).rows[0].id;
    const lead = (await db.query("SELECT public.save_sales_lead(NULL, $1::jsonb, true) AS id", [JSON.stringify({
      title: "Totals check", source: "referral", organization_id: org, owner_id: ids.staff, needs: "Checking totals for tests.",
      next_action: "Call", next_action_on: "2027-01-10", businesses: [{ business: "concepts_hub", is_primary: true }] })])).rows[0].id;
    await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [lead, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
    await db.query("SELECT public.set_sales_lead_status($1, 'qualified', NULL, NULL)", [lead]);
    const [o] = (await db.query("SELECT public.create_opportunities_from_lead($1, $2::jsonb) AS r", [lead, JSON.stringify([{ business: "concepts_hub", owner_id: ids.staff }])])).rows[0].r;
    for (const c of cases) {
      const id = (await db.query("SELECT public.create_proposal($1::jsonb) AS id", [JSON.stringify({ opportunity_id: o.id })])).rows[0].id;
      await db.query("SELECT public.replace_proposal_items($1, $2::jsonb)", [id, JSON.stringify(c.lines.map((l, i) => ({ ...l, description: `Line ${i + 1}` })))]);
      if (c.rate > 0) await db.query("SELECT public.save_proposal($1, $2::jsonb)", [id, JSON.stringify({ tax_label: "VAT", tax_rate: c.rate })]);
      await db.exec("RESET ROLE");
      const ver = (await db.query("SELECT id, tax_rate FROM public.proposal_versions WHERE proposal_id = $1", [id])).rows[0];
      const sqlT = (await db.query("SELECT * FROM public.proposal_compute_totals($1)", [ver.id])).rows[0];
      await db.exec("SET ROLE authenticated");
      const js = computeTotals(c.lines, ver.tax_rate);
      assert.equal(js.subtotal, Number(sqlT.subtotal), "subtotal");
      assert.equal(js.discount_total, Number(sqlT.discount_total), "discount");
      assert.equal(js.tax_amount, Number(sqlT.tax_amount), `tax at ${c.rate}`);
      assert.equal(js.total, Number(sqlT.total), "total");
    }
  });
});

