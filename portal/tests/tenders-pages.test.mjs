// Phase 5 pages: every column the tender pages and actions name in a Supabase query exists in the
// migrated schema (the client is untyped, so tsc cannot catch this), and server components never
// call a function exported from a "use client" module (Next.js refuses that at run time).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "./helpers/db.mjs";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
const FILES = [
  "app/admin/tenders/[id]/page.tsx", "app/admin/tenders/library/page.tsx", "app/admin/tenders/data.ts", "app/admin/tenders/page.tsx",
  "app/admin/tenders/related-tenders.tsx", "lib/actions/tenders.ts", "lib/activities/load.ts", "app/admin/layout.tsx",
];

test("tender pages and actions only query columns that exist", async () => {
  const db = await createDb();
  const cols = {};
  for (const r of (await db.query("SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = 'public'")).rows) {
    (cols[r.t] ??= new Set()).add(r.c);
  }
  const bad = [];
  let checked = 0;
  for (const f of FILES) {
    const s = read(f);
    const re = /\.from\("([a-z_]+)"\)([\s\S]*?)(?=;|\n\s*(?:const|let|return|\]|\}\)|supabase\.))/g;
    for (const m of s.matchAll(re)) {
      const [, t, chain] = m;
      if (!cols[t]) { bad.push(`${f}: unknown table ${t}`); continue; }
      const names = [];
      const sel = /\.select\("([^"]*)"/.exec(chain);
      if (sel && sel[1] !== "*") for (const part of sel[1].split(",")) {
        const p = part.trim();
        if (p && !p.includes("(")) names.push(p.split(":").pop().trim());
      }
      for (const mm of chain.matchAll(/\.(?:eq|neq|order|is|in|lte|gte|lt|gt|not)\("([a-z_]+)"/g)) names.push(mm[1]);
      for (const n of names) { checked++; if (!cols[t].has(n)) bad.push(`${f}: ${t}.${n}`); }
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(checked > 60, `${checked} column references checked`);
});

test("server components do not call functions exported from client modules", () => {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(e)) files.push(p);
    }
  };
  walk(fileURLToPath(new URL("app/admin/tenders", root)));
  const isClient = (src) => /^\s*["']use client["']/.test(src);
  const bad = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (isClient(src)) continue;
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(\.{1,2}\/[^"]+)"/g)) {
      const target = join(f, "..", m[2]);
      const candidates = [`${target}.tsx`, `${target}.ts`];
      const file = candidates.find((c) => { try { return statSync(c).isFile(); } catch { return false; } });
      if (!file || !isClient(readFileSync(file, "utf8"))) continue;
      for (const name of m[1].split(",").map((x) => x.trim()).filter((x) => x && !x.startsWith("type "))) {
        // Components (capitalised, used as JSX) may cross the boundary; plain function calls may not.
        if (new RegExp(`\\b${name}\\(`).test(src)) bad.push(`${f}: calls ${name}() from client module ${m[2]}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
