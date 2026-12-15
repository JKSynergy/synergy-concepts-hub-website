// ESM resolve hooks for the tender action tests: next/cache, the Supabase server client
// (PGlite as the signed-in user) and the service client (an in-memory storage bucket)
// go to stubs; the "@/" alias maps to real .ts files.
const ROOT = new URL("../../", import.meta.url); // portal/

const STUBS = new Map(Object.entries({
  "next/cache": "tests/helpers/stub-next-cache.mjs",
  "@/lib/supabase/server": "tests/helpers/bizdev-supabase-stub.mjs",
  "@/lib/supabase/admin": "tests/helpers/stub-tender-storage.mjs",
}));

export async function resolve(specifier, context, next) {
  if (STUBS.has(specifier)) return { url: new URL(STUBS.get(specifier), ROOT).href, shortCircuit: true };
  if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", ROOT).href, shortCircuit: true };
  return next(specifier, context);
}
