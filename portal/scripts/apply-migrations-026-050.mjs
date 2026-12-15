// Catch-up runner: brings DEV from its current state to migration 050.
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// DEV was found to have 001–025, 028, 031–036 but not 026, 027, 029, 030, 037–050.
// For each pending migration, in order:
//   1. pre-check that its marker objects are absent (refuse if partially present);
//   2. run the file inside its transaction but hold the COMMIT (041 has none and is wrapped here);
//   3. inside that transaction: its marker objects exist, and an integrity check: every existing table keeps its row count and, over its ORIGINAL columns,
//      an identical content hash, so no existing customer, project, agreement or financial row changed.
//   4. COMMIT only if both pass, otherwise ROLLBACK. Stops at the first failure. Take a snapshot first (scripts/phase2c-dev-snapshot.mjs).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";

const col = (t, c) => `EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}' AND column_name='${c}')`;
const fn = (n) => `EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname='${n}')`;
const tbl = (t) => `(to_regclass('public.${t}') IS NOT NULL)`;

export const PENDING = [
  ["026_invoice_scope_of_work.sql", col("invoices", "scope_of_work")],
  ["027_provider_railway_enhancement.sql", col("provider_accounts", "railway_workspace_id")],
  ["029_phase3b_application_level_suspension.sql", `${col("systems", "suspended_at")} AND ${fn("suspend_application_system")}`],
  ["030_phase3b_managed_system_status_tokens.sql", `${col("systems", "status_token_hash")} AND ${fn("set_system_status_token_hash")}`],
  ["037_itemised_service_billing.sql", `${tbl("service_packages")} AND ${tbl("support_requests")}`],
  ["038_agreement_contracts.sql", fn("bill_agreement_period")],
  ["039_quote_intake_hardening.sql", tbl("quote_intake_events")],
  ["040_capture_films_quotes.sql", tbl("quote_catalogs")],
  ["041_allow_invoice_line_item_edits_after_payment.sql",
    `(pg_get_functiondef('public.line_items_before_write'::regproc) NOT LIKE '%cannot change after a payment%')`],
  ["042_client_deliveries.sql", tbl("deliveries")],
  ["043_delivery_galleries.sql", tbl("delivery_shares")],
  ["044_delivery_albums.sql", tbl("delivery_albums")],
  ["045_delivery_album_sections.sql", col("delivery_albums", "section")],
  ["046_delivery_album_covers.sql", col("delivery_albums", "cover_file_id")],
  ["047_delivery_selection_and_views.sql", tbl("delivery_view_counts")],
  ["048_delivery_client_messages.sql", col("deliveries", "client_notified_at")],
  ["049_delivery_file_order_hide_delete.sql", col("delivery_files", "hidden")],
  ["050_delivery_extras.sql", tbl("delivery_comments")],
];

export async function runCatchUp({ env = process.env } = {}) {
  const target = assertDevTarget(env);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (!writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);
  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  console.log(`[catch-up] Target verified as DEV (${target.ref}).`);

  const client = await openPgConnection(target.dbUrl);
  const one = async (sql) => (await client.query(sql)).rows[0];
  const log = [];

  // Fingerprint every existing table over the columns it has NOW. Re-checked after each migration.
  const baseTables = (await client.query(
    `SELECT c.relname, array_agg(a.attname::text ORDER BY a.attnum) AS cols
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
      GROUP BY c.relname ORDER BY c.relname`)).rows;
  const fingerprint = async () => {
    const out = {};
    for (const { relname, cols } of baseTables) {
      // jsonb_build_object takes at most 100 args (50 columns); chunk if wider.
      const chunks = [];
      for (let i = 0; i < cols.length; i += 40) chunks.push(cols.slice(i, i + 40).map((c) => `'${c}', "${c}"`).join(", "));
      const expr = chunks.map((ch) => `jsonb_build_object(${ch})`).join(" || ");
      const r = await one(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h
                             FROM (SELECT ${expr} AS x FROM public."${relname}") s`);
      out[relname] = `${r.n}:${r.h}`;
    }
    return out;
  };

  try {
    const before = await fingerprint();
    console.log(`[catch-up] Fingerprinted ${Object.keys(before).length} existing tables.`);

    // Preflight: every pending marker absent, so nothing is half-applied.
    for (const [f, marker] of PENDING) {
      const r = await one(`SELECT ${marker} AS ok`).catch((e) => ({ ok: `error: ${e.message}` }));
      if (r.ok !== false) throw new Error(`Preflight: ${f} looks already (partly) applied (${r.ok}). Refusing.`);
    }
    console.log(`[catch-up] Preflight: all ${PENDING.length} pending migrations absent.`);

    for (const [f, marker] of PENDING) {
      const raw = readFileSync(resolve("supabase/migrations", f), "utf8");
      const sha256 = createHash("sha256").update(raw).digest("hex");
      // Open the file's transaction but hold its COMMIT: checks run inside it, and it commits only if they pass.
      const lastCommit = raw.lastIndexOf("\nCOMMIT;");
      const body = /^BEGIN;/m.test(raw) ? raw.slice(0, lastCommit) + "\n" + raw.slice(lastCommit + "\nCOMMIT;".length) : `BEGIN;\n${raw}`;
      if (/^BEGIN;/m.test(raw) && lastCommit < 0) throw new Error(`${f}: BEGIN without COMMIT`);
      try {
        await client.query(body);
        const post = await one(`SELECT ${marker} AS ok`);
        if (post.ok !== true) throw new Error(`marker check is ${post.ok}`);
        const now = await fingerprint();
        const changed = Object.keys(before).filter((t) => before[t] !== now[t]);
        if (changed.length) throw new Error(`existing rows would change in ${changed.join(", ")}`);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        log.push({ file: f, sha256, status: "ROLLED_BACK", error: e.message });
        throw new Error(`${f} rolled back: ${e.message}`);
      }
      log.push({ file: f, sha256, status: "APPLIED", markerOk: true, existingRowsUnchanged: true });
      console.log(`  APPLIED ${f}  (marker ok, ${Object.keys(before).length} existing tables unchanged)`);
    }

    const report = { projectRef: target.ref, timestamp: new Date().toISOString(), status: "PASS", migrations: log };
    mkdirSync("phase2c-reports", { recursive: true });
    writeFileSync(join("phase2c-reports", "migration-026-050-catch-up-report.json"), redact(JSON.stringify(report, null, 2)));
    console.log(`[catch-up] PASS — ${log.length} migrations; report at phase2c-reports/migration-026-050-catch-up-report.json`);
    return report;
  } catch (e) {
    const report = { projectRef: target.ref, timestamp: new Date().toISOString(), status: "FAIL", error: e.message, migrations: log };
    mkdirSync("phase2c-reports", { recursive: true });
    writeFileSync(join("phase2c-reports", "migration-026-050-catch-up-report.json"), redact(JSON.stringify(report, null, 2)));
    throw e;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-026-050.mjs");
if (isMain) {
  const env = {};
  if (existsSync(".env.phase2c")) {
    readFileSync(".env.phase2c", "utf8").split("\n").forEach((l) => {
      const m = l.match(/^\s*([^#][^=]*)=(.*)$/);
      if (m) env[m[1].trim()] = m[2].trim();
    });
  }
  env.PHASE2C_DEV_PROJECT_REF = "outuocpsotiozkpyksex";
  env.PHASE2C_CONFIRM_DEV_WRITES = "outuocpsotiozkpyksex";
  runCatchUp({ env })
    .then(() => {})
    .catch((e) => { console.error("[catch-up] STOPPED:", e.message); process.exit(1); });
}
