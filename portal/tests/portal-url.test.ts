import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredPortalUrl, getInviteRedirectUrl } from "../lib/portal-url.ts";

// Production's NEXT_PUBLIC_PORTAL_URL carried a trailing line break, so invites
// asked Supabase to redirect to "https://portal…com\n/auth/callback"; Supabase
// rejected it and sent the invitee to the bare site instead of Set password.
test("trailing line breaks, spaces and slashes are removed from the configured portal address", () => {
  assert.equal(configuredPortalUrl("https://portal.example.com\n"), "https://portal.example.com");
  assert.equal(configuredPortalUrl("https://portal.example.com\r\n"), "https://portal.example.com");
  assert.equal(configuredPortalUrl("  https://portal.example.com/ "), "https://portal.example.com");
  assert.equal(configuredPortalUrl("https://example.com/portal//"), "https://example.com/portal");
  assert.equal(configuredPortalUrl("http://localhost:3000"), "http://localhost:3000");
});

test("an empty or unusable value counts as not configured", () => {
  for (const v of [undefined, "", "   \n", "portal.example.com", "javascript:alert(1)", "ftp://portal.example.com"]) {
    assert.equal(configuredPortalUrl(v), null, String(v));
  }
});

test("invite redirect address has no whitespace even when the setting does", () => {
  const before = process.env.NEXT_PUBLIC_PORTAL_URL;
  try {
    process.env.NEXT_PUBLIC_PORTAL_URL = "https://portal.example.com\n";
    const url = getInviteRedirectUrl(new Request("https://internal.example/api/admin/invite-staff"));
    assert.equal(url, "https://portal.example.com/auth/callback");
    assert.doesNotMatch(url, /\s/);
    delete process.env.NEXT_PUBLIC_PORTAL_URL;
    assert.equal(getInviteRedirectUrl(new Request("https://portal.example.org/api/x")), "https://portal.example.org/auth/callback");
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_PORTAL_URL; else process.env.NEXT_PUBLIC_PORTAL_URL = before;
  }
});
