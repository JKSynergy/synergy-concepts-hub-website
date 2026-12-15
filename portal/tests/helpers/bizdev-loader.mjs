// ESM resolve hooks for the organisation action tests: next/cache and the
// Supabase server client go to stubs; the "@/" alias maps to real .ts files.
const ROOT = new URL("../../", import.meta.url); // portal/

const STUBS = new Map(Object.entries({
  "next/cache": "tests/helpers/stub-next-cache.mjs",
  "@/lib/supabase/server": "tests/helpers/bizdev-supabase-stub.mjs",
}));

export async function resolve(specifier, context, next) {
  if (STUBS.has(specifier)) return { url: new URL(STUBS.get(specifier), ROOT).href, shortCircuit: true };
  if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", ROOT).href, shortCircuit: true };
  return next(specifier, context);
}
