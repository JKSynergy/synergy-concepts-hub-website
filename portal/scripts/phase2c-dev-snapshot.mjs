// Logical recovery point of the DEV database (no pg_dump needed). READ ONLY.
// Writes to phase2c-reports/dev-snapshot-<timestamp>/ (git-ignored):
//   data/<table>.json        every row of every public table, plus storage.buckets
//   catalog.json             columns, constraints, indexes, policies, triggers, grants, functions, views
//   manifest.json            row counts and sha256 per file
// DEV only: the same guard as every Phase 2C script. Never prints keys or rows.
import { writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";

export async function snapshotDev({ env = process.env } = {}) {
  const target = assertDevTarget(env);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = resolve("phase2c-reports", `dev-snapshot-${stamp}`);
  mkdirSync(join(dir, "data"), { recursive: true });
  const client = await openPgConnection(target.dbUrl);
  const manifest = { projectRef: target.ref, takenAt: new Date().toISOString(), files: [] };
  const save = (rel, obj, rows) => {
    const text = JSON.stringify(obj);
    writeFileSync(join(dir, rel), text);
    manifest.files.push({ file: rel, rows, sha256: createHash("sha256").update(text).digest("hex") });
  };
  try {
    // One consistent snapshot of the whole database.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = (await client.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1`)).rows.map((r) => r.relname);
    for (const t of tables) {
      const rows = (await client.query(`SELECT * FROM public.${JSON.stringify(t).slice(1, -1).replace(/[^a-z0-9_]/g, "")}`)).rows;
      save(`data/${t}.json`, rows, rows.length);
    }
    const buckets = (await client.query(`SELECT * FROM storage.buckets ORDER BY id`)).rows;
    save("data/storage.buckets.json", buckets, buckets.length);

    const q = async (sql) => (await client.query(sql)).rows;
    const catalog = {
      columns: await q(`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, ordinal_position
                         FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`),
      constraints: await q(`SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
                             FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`),
      indexes: await q(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2`),
      policies: await q(`SELECT tablename, policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE schemaname IN ('public','storage') ORDER BY 1, 2`),
      triggers: await q(`SELECT tgrelid::regclass::text AS tbl, tgname, pg_get_triggerdef(oid) AS def
                          FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text NOT LIKE 'auth.%' ORDER BY 1, 2`),
      table_grants: await q(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
                              WHERE table_schema = 'public' ORDER BY 1, 2, 3`),
      rls: await q(`SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`),
      functions: await q(`SELECT p.oid::regprocedure::text AS sig, pg_get_functiondef(p.oid) AS def, p.proacl::text AS acl
                           FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f','p') ORDER BY 1`),
      views: await q(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public' ORDER BY 1`),
      types: await q(`SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
                       FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typnamespace = 'public'::regnamespace GROUP BY 1 ORDER BY 1`),
    };
    save("catalog.json", catalog, Object.values(catalog).reduce((n, a) => n + a.length, 0));
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { dir, manifest };
}

/** The only project this script may snapshot. The URL's ref must equal it (assertDevTarget). */
export const SNAPSHOT_PROJECT_REF = "outuocpsotiozkpyksex";

/**
 * Settings come from the environment the caller provides, like every Phase 2C script
 * (`npm run phase2c:snapshot` loads .env.phase2c with --env-file). The project ref is pinned
 * here, so a different URL in the environment is refused before any connection is made.
 */
export const snapshotEnv = (base = process.env) => ({ ...base, PHASE2C_DEV_PROJECT_REF: SNAPSHOT_PROJECT_REF });

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("phase2c-dev-snapshot.mjs");
if (isMain) {
  snapshotDev({ env: snapshotEnv() })
    .then(({ dir, manifest }) => {
      const data = manifest.files.filter((f) => f.file.startsWith("data/"));
      console.log(`[snapshot] ${data.length} tables, ${data.reduce((n, f) => n + f.rows, 0)} rows; catalog ${manifest.files.find((f) => f.file === "catalog.json").rows} entries`);
      console.log(`[snapshot] written to ${dir}`);
    })
    .catch((e) => { console.error("[snapshot] ERROR:", e.message); process.exit(1); });
}
