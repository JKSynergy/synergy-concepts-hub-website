// Phase A: business workspaces + shared services navigation (lib/navigation/workspaces.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { NAV_GROUPS, navFor, isItemActive, activeGroupFor } from "../lib/navigation/workspaces.ts";
import { adminRouteRedirect, ROLES, type Role } from "../lib/security/roles.ts";

const hrefs = (role: Role) => navFor(role).flatMap((g) => g.items.filter((i) => !i.external).map((i) => i.href));
const groups = (role: Role) => navFor(role).map((g) => g.label);

test("four business workspaces, then the five shared areas, in order", () => {
  assert.deepEqual(
    NAV_GROUPS.map((g) => `${g.kind}:${g.label}`),
    [
      "workspace:Concepts Hub", "workspace:Capture Films", "workspace:Creative Hub", "workspace:Multimedia Academy",
      "shared:Business development", "shared:Customers and contacts", "shared:Finance", "shared:Action Center", "shared:Administration",
    ]
  );
});

test("every linked route exists as a page (no placeholders, no broken links)", () => {
  for (const g of NAV_GROUPS) for (const i of g.items.filter((x) => !x.external)) {
    const file = `app${i.href}/page.tsx`;
    assert.ok(existsSync(file), `${i.label} links to ${i.href}, but ${file} does not exist`);
  }
});

test("no role is shown a link that the middleware would redirect it away from", () => {
  for (const role of ROLES) {
    for (const href of hrefs(role)) {
      assert.equal(adminRouteRedirect(role, href), null, `${role} is shown ${href} but would be redirected`);
    }
  }
});

test("admin sees every workspace and shared area, including Academy and Team", () => {
  assert.deepEqual(groups("admin"), [
    "Concepts Hub", "Capture Films", "Creative Hub", "Multimedia Academy",
    "Business development", "Customers and contacts", "Finance", "Action Center", "Administration",
  ]);
  for (const h of ["/admin/academy", "/admin/staff", "/admin/invoices", "/admin/services/capture-films", "/admin/organisations", "/admin/contacts"]) {
    assert.ok(hrefs("admin").includes(h), h);
  }
});

test("staff: no finance, Academy or Team links; Capture Films price list visible (read-only page)", () => {
  const h = hrefs("staff");
  for (const blocked of ["/admin/invoices", "/admin/academy", "/admin/staff"]) assert.ok(!h.includes(blocked), blocked);
  assert.ok(h.includes("/admin/services/capture-films"));
  assert.ok(h.includes("/admin/services/capture-films/quotations"));
  assert.ok(!groups("staff").includes("Multimedia Academy"));
  assert.ok(h.includes("/admin/organisations") && h.includes("/admin/contacts"), "staff work organisations and contacts");
  assert.ok(groups("staff").includes("Business development"));
});

test("finance keeps exactly its previous reach (plus the Action Center it could already open)", () => {
  assert.deepEqual(hrefs("finance").sort(), [
    "/admin/agreements", "/admin/clients", "/admin/invoices", "/admin/operations",
    "/admin/operations/action-center", "/admin/projects", "/admin/support",
  ]);
  assert.ok(!groups("finance").includes("Capture Films"));
  assert.ok(!groups("finance").includes("Business development"), "finance has no Business Development access (G.2-1)");
  assert.ok(!groups("finance").includes("Creative Hub"));
});

test("clients and unknown roles get no admin navigation", () => {
  assert.deepEqual(navFor("client"), []);
  assert.deepEqual(navFor(null), []);
});

test("Business development: Lead qualification, Sales pipeline, Follow-ups, Tenders, Proposals and Insights; admin and staff only", () => {
  const g = navFor("staff").find((x) => x.label === "Business development")!;
  assert.deepEqual(g.items.map((i) => i.href), ["/admin/qualification", "/admin/pipeline", "/admin/activities", "/admin/tenders", "/admin/proposals", "/admin/insights"]);
  assert.deepEqual(g.items.map((i) => i.label), ["Lead qualification", "Sales pipeline", "Follow-ups", "Tenders and RFQs", "Proposals and quotations", "Insights"]);
  assert.equal(g.items[2].badge, "followups", "the Follow-ups link carries the due count (A15)");
  assert.equal(g.items[3].badge, "tenders", "the Tenders link carries the attention count (Phase 5)");
  assert.equal(g.items[4].badge, "proposals", "the Proposals link carries the attention count (Phase 6)");
  assert.ok(!navFor("finance").some((x) => x.items.some((i) => i.href === "/admin/proposals")), "finance gets no proposals link (R18)");
  assert.equal(g.items[5].label, "Insights", "Insights comes after Proposals (Phase 7)");
  assert.ok(!navFor("finance").some((x) => x.items.some((i) => i.href === "/admin/insights")), "finance gets no Insights link (Q7)");
  assert.equal(g.note, undefined, "the 'later phase' note is gone now that tenders exist");
  assert.ok(!navFor("finance").some((x) => x.items.some((i) => i.href === "/admin/tenders")), "finance gets no tenders link");
  // Phase 4 and 5: follow-ups, the contact page and tenders are for admin and staff only.
  for (const path of ["/admin/activities", "/admin/activities/abc", "/admin/contacts/abc", "/admin/tenders", "/admin/tenders/abc", "/admin/tenders/library", "/admin/proposals", "/admin/proposals/abc", "/admin/insights"]) {
    assert.equal(adminRouteRedirect("staff", path), null, path);
    assert.equal(adminRouteRedirect("admin", path), null, path);
    assert.equal(adminRouteRedirect("finance", path), "/admin/invoices", path);
    assert.equal(adminRouteRedirect("client", path), "/client", path);
  }
  assert.equal(adminRouteRedirect("staff", "/admin/qualification"), null);
  assert.equal(adminRouteRedirect("staff", "/admin/qualification/abc"), null);
  assert.equal(adminRouteRedirect("finance", "/admin/qualification"), "/admin/invoices");
  assert.equal(adminRouteRedirect("finance", "/admin/qualification/abc"), "/admin/invoices");
  assert.equal(adminRouteRedirect("client", "/admin/qualification"), "/client");
  // Phase 3: the pipeline is for admin and staff; the permitted-moves screen is admin only.
  for (const path of ["/admin/pipeline", "/admin/pipeline/board", "/admin/pipeline/abc"]) {
    assert.equal(adminRouteRedirect("staff", path), null, path);
    assert.equal(adminRouteRedirect("admin", path), null, path);
    assert.equal(adminRouteRedirect("finance", path), "/admin/invoices", path);
    assert.equal(adminRouteRedirect("client", path), "/client", path);
  }
  assert.equal(adminRouteRedirect("admin", "/admin/pipeline/stages"), null);
  assert.equal(adminRouteRedirect("staff", "/admin/pipeline/stages"), "/admin");
  assert.equal(adminRouteRedirect("finance", "/admin/pipeline/stages"), "/admin/invoices");
  assert.ok(navFor("admin").some((x) => x.label === "Business development"));
  assert.ok(!navFor("finance").some((x) => x.label === "Business development"));
  assert.deepEqual(navFor("client"), []);
});

test("Creative Hub is a note, never a link", () => {
  const g = navFor("admin").find((x) => x.label === "Creative Hub")!;
  assert.equal(g.items.length, 0);
  assert.match(g.note ?? "", /No Creative Hub screens yet/);
});

test("exactly one item is current for each page, and the right workspace is named", () => {
  const cases: [string, string, string][] = [
    ["/admin", "Dashboard", "Concepts Hub"],
    ["/admin/bookings/123", "Enquiries", "Concepts Hub"],
    ["/admin/services/capture-films", "Price list", "Capture Films"],
    ["/admin/services/capture-films/quotations", "Quotations", "Capture Films"],
    ["/admin/services", "Services", "Administration"],
    ["/admin/academy", "Legacy course list", "Multimedia Academy"],
    ["/admin/operations/action-center", "Action Center", "Action Center"],
    ["/admin/operations/tasks", "Operations", "Administration"],
    ["/admin/finances/packages", "Invoices and payments", "Finance"],
    ["/admin/clients/abc", "Client accounts", "Customers and contacts"],
    ["/admin/organisations", "Organisations", "Customers and contacts"],
    ["/admin/organisations/abc", "Organisations", "Customers and contacts"],
    ["/admin/organisations/client-links", "Organisations", "Customers and contacts"],
    ["/admin/contacts", "Contacts", "Customers and contacts"],
  ];
  for (const [path, label, group] of cases) {
    const current = NAV_GROUPS.flatMap((g) => g.items).filter((i) => isItemActive(i, path));
    assert.deepEqual(current.map((i) => i.label), [label], path);
    assert.equal(activeGroupFor(path)?.label, group, path);
  }
});

test("shell keeps same-tab links, a labelled nav per group and the keyboard drawer", () => {
  const shell = readFileSync("components/ux/app-shell.tsx", "utf8");
  assert.ok(!/target=/.test(shell), "navigation must open in the same tab");
  assert.match(shell, /<nav className="ux-nav" aria-label=\{g\.ariaLabel\}>/);
  assert.match(shell, /e\.key === "Escape"/);
  assert.match(shell, /aria-current=\{active\(i\) \? "page" : undefined\}/);
  const admin = readFileSync("components/ux/admin-shell.tsx", "utf8");
  assert.match(admin, /navFor\(role\)/);
});

test("Academy links to its own system (analytics included) instead of duplicating it; admin only", () => {
  const academy = NAV_GROUPS.find((g) => g.id === "academy")!;
  const ext = academy.items.filter((i) => i.external);
  assert.deepEqual(ext.map((i) => i.href), [
    "https://synergymultimediaacademy.com/admin",
    "https://synergymultimediaacademy.com/admin/website-analytics",
  ]);
  for (const i of ext) {
    assert.ok(i.href.startsWith("https://"), "external links are absolute https");
    assert.deepEqual([...i.roles], ["admin"]);
    assert.equal(isItemActive(i, i.href), false);
  }
  assert.ok(!navFor("staff").some((g) => g.id === "academy"));
  const shell = readFileSync("components/ux/app-shell.tsx", "utf8");
  assert.match(shell, /i\.external \? \(/);
  assert.match(shell, /\(opens another system\)/);
});
