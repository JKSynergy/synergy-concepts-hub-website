// Supabase server-client stand-in for the organisation action tests.
// .rpc() calls the real migration-053 functions in PGlite as the signed-in user
// (role authenticated + JWT sub), so RLS and the functions' own role checks apply.
// .from(t).select().eq().single() covers the caller's profile lookup only.

let _db = null;
let _user = null;
export function __setDb(db) { _db = db; }
export function __setUser(id) { _user = id; }

async function asCaller(fn) {
  if (!_user) return fn();
  await _db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${_user}', false);`);
  try {
    return await fn();
  } finally {
    await _db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
  }
}

export async function createClient() {
  return {
    auth: { getUser: async () => ({ data: { user: _user ? { id: _user } : null } }) },
    from(table) {
      const filters = [];
      const nulls = [];
      const chain = {
        select() { return chain; },
        eq(col, val) { filters.push([col, val]); return chain; },
        is(col, val) { if (val === null) nulls.push(col); return chain; },
        async single() {
          const where = [...filters.map(([c], i) => `${c} = $${i + 1}`), ...nulls.map((c) => `${c} IS NULL`)].join(" AND ") || "true";
          const r = await asCaller(() => _db.query(`SELECT * FROM public.${table} WHERE ${where} LIMIT 1`, filters.map(([, v]) => v)));
          return { data: r.rows[0] ?? null, error: null };
        },
        maybeSingle() { return chain.single(); },
      };
      return chain;
    },
    async rpc(name, params = {}) {
      const keys = Object.keys(params);
      const args = keys.map((k, i) => `${k} => $${i + 1}`).join(", ");
      const values = keys.map((k) => {
        const v = params[k];
        // Objects and arrays of objects are jsonb parameters; arrays of strings are text[].
        const json = v !== null && typeof v === "object" && (k === "p" || !Array.isArray(v) || v.some((x) => x !== null && typeof x === "object"));
        return json ? JSON.stringify(v) : v;
      });
      try {
        const r = await asCaller(() => _db.query(`SELECT * FROM public.${name}(${args})`, values));
        const cols = r.fields.map((f) => f.name);
        const scalar = cols.length === 1 && cols[0] === name;
        return { data: scalar ? r.rows[0]?.[name] ?? null : r.rows, error: null };
      } catch (e) {
        return { data: null, error: { code: e.code, message: e.message, details: e.detail ?? null } };
      }
    },
  };
}
