// Client Acquisition Phase 0 + 1, pure code: business units and vocabularies stay identical
// to the migrations, input validation, role helpers and route policy for the new screens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { BUSINESS_UNITS, BUSINESS_CODES, businessLabel, isBusinessCode } from "../lib/business-units.ts";
import * as V from "../lib/organisations/vocab.ts";
import { normaliseWebsite, validateBusinessRelationship, validateContact, validateOrganisation } from "../lib/organisations/validate.ts";
import * as R from "../lib/security/roles.ts";

const m051 = readFileSync("supabase/migrations/051_business_units.sql", "utf8");
const m052 = readFileSync("supabase/migrations/052_organisations_and_contacts.sql", "utf8");
// Migration 073 replaced the sector check (it added finance).
const m073 = readFileSync("supabase/migrations/073_prospect_import.sql", "utf8");

/** The values of `column IN (...)` in a CHECK constraint of migration 052. */
function checkList(sql: string, column: string): string[] {
  const m = sql.match(new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)`));
  assert.ok(m, `no CHECK list for ${column}`);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
}

test("business units in code match migration 051 (codes, names, order)", () => {
  assert.deepEqual(BUSINESS_CODES, ["concepts_hub", "capture_films", "creative_hub", "academy"]);
  assert.deepEqual(checkList(m051, "code"), [...BUSINESS_CODES]);
  BUSINESS_UNITS.forEach((b, i) => {
    assert.ok(m051.includes(`('${b.code}', '${b.name}', '${b.shortName}', ${i + 1})`), b.code);
  });
  assert.equal(isBusinessCode("capture_films"), true);
  assert.equal(isBusinessCode("bakery"), false);
  assert.equal(businessLabel("creative_hub"), "Creative Hub");
});

test("every vocabulary list matches its CHECK constraint in migration 052 (sector: 073)", () => {
  const pairs: [readonly { value: string }[], string][] = [
    [V.ORG_KINDS, "kind"], [V.SECTORS, "sector"], [V.LIFECYCLES, "lifecycle"], [V.RESEARCH_STATUSES, "research_status"],
    [V.LEAD_SOURCES, "lead_source"], [V.RELATIONSHIP_STATUSES, "relationship_status"], [V.CONTACT_ROLES, "contact_role"],
    [V.CHANNELS, "preferred_channel"], [V.CONSENT_BASES, "consent_basis"],
  ];
  for (const [list, col] of pairs) assert.deepEqual(list.map((o) => o.value), checkList(col === "sector" ? m073 : m052, col), col);
  assert.ok(V.SECTORS.some((o) => o.value === "finance"), "finance sector (073)");
});

test("the target sectors from the business brief are all available", () => {
  for (const s of ["hospitality", "real_estate", "education", "healthcare", "religious", "corporate", "ngo"]) {
    assert.ok(V.SECTORS.some((o) => o.value === s), s);
  }
});

test("websites are normalised to full addresses; nonsense is refused", () => {
  assert.equal(normaliseWebsite("serena.co.ug"), "https://serena.co.ug");
  assert.equal(normaliseWebsite("http://www.serena.co.ug/"), "http://www.serena.co.ug");
  assert.equal(normaliseWebsite("  "), null);
  assert.equal(normaliseWebsite("not a site"), null);
  assert.equal(normaliseWebsite("localhost"), null);
  assert.equal(normaliseWebsite("javascript:alert(1)"), null);
});

test("organisation validation: defaults, trimming, closed lists and clear messages", () => {
  const ok = validateOrganisation({ name: "  Watoto Church  ", public_email: "INFO@Watoto.com", latitude: "0.3136", longitude: "32.5811" });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.name, "Watoto Church");
    assert.equal(ok.value.kind, "organisation");
    assert.equal(ok.value.lifecycle, "prospect");
    assert.equal(ok.value.research_status, "unresearched");
    assert.equal(ok.value.public_email, "info@watoto.com");
    assert.equal(ok.value.latitude, "0.3136");
    assert.equal(ok.value.sector, null);
  }
  const bad = validateOrganisation({ name: "W", sector: "bakeries", lifecycle: "won", owner_id: "abc", social_links: { instagram: "nope" } });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    const msg = bad.errors.join(" ");
    for (const part of ["name", "sector", "relationship status", "owner", "Instagram"]) assert.match(msg, new RegExp(part), part);
  }
  const individual = validateOrganisation({ name: "Grace and Daniel", kind: "individual" });
  assert.ok(individual.ok && individual.value.kind === "individual");
});

test("contact and relationship validation", () => {
  const c = validateContact({ full_name: "Sarah N", email: "Sarah@KIS.ac.ug", contact_role: "marketing", preferred_channel: "whatsapp" });
  assert.ok(c.ok && c.value.email === "sarah@kis.ac.ug");
  const d = validateContact({ full_name: "S", email: "x", phone: "call me", contact_role: "boss", preferred_channel: "fax", consent_basis: "guess" });
  assert.equal(d.ok, false);
  if (!d.ok) assert.equal(d.errors.length, 6);
  assert.ok(validateContact({ full_name: "Brian" }).ok, "only a name is required");
  assert.ok(validateBusinessRelationship({ business: "academy", status: "partner", owner: "", notes: "" }).ok);
  assert.equal(validateBusinessRelationship({ business: "other", status: "won", owner: "x", notes: "" }).ok, false);
});

test("roles: Business Development is admin and staff; finance and clients have none (decision G.2-1)", () => {
  assert.equal(R.canUseBusinessDevelopment("admin"), true);
  assert.equal(R.canUseBusinessDevelopment("staff"), true);
  assert.equal(R.canUseBusinessDevelopment("finance"), false);
  assert.equal(R.canUseBusinessDevelopment("client"), false);
  assert.equal(R.canUseBusinessDevelopment(null), false);
  assert.equal(R.canAdministerBusinessDevelopment("admin"), true);
  assert.equal(R.canAdministerBusinessDevelopment("staff"), false);
});

test("route policy for the new screens", () => {
  for (const p of ["/admin/organisations", "/admin/organisations/abc", "/admin/contacts"]) {
    assert.equal(R.adminRouteRedirect("admin", p), null, p);
    assert.equal(R.adminRouteRedirect("staff", p), null, p);
    assert.equal(R.adminRouteRedirect("finance", p), "/admin/invoices", `finance is redirected from ${p}`);
    assert.equal(R.adminRouteRedirect("client", p), "/client", p);
  }
  assert.equal(R.adminRouteRedirect("staff", "/admin/organisations/client-links"), "/admin", "the backfill review is admin-only");
  assert.equal(R.adminRouteRedirect("admin", "/admin/organisations/client-links"), null);
});

test("screens exist, check access on the server, and never create sign-in accounts", () => {
  const pages = ["app/admin/organisations/page.tsx", "app/admin/organisations/[id]/page.tsx", "app/admin/contacts/page.tsx", "app/admin/organisations/client-links/page.tsx"];
  for (const p of pages) {
    assert.ok(existsSync(p), p);
    assert.match(readFileSync(p, "utf8"), /requireBusinessDevelopment\(/, `${p} checks access on the server`);
  }
  assert.match(readFileSync("app/admin/organisations/client-links/page.tsx", "utf8"), /requireBusinessDevelopment\(\{ adminOnly: true \}\)/);
  const actions = readFileSync("lib/actions/organisations.ts", "utf8");
  assert.ok(!/auth\.admin|inviteUserByEmail|createUser|createAdminClient|service_role/.test(actions), "no account creation or service-role use");
  assert.ok(!/\.from\("organi[sz]ations?"\)\.(insert|update|delete|upsert)/.test(actions), "no direct table writes; RPCs only");
});
