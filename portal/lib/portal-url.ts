/**
 * The portal's public address from NEXT_PUBLIC_PORTAL_URL, cleaned up.
 *
 * The configured value is trimmed and parsed, because a stray line break or
 * space at the end (easy to paste into a hosting dashboard) otherwise ends up
 * inside every link built from it. Supabase then rejects an invite's
 * redirect address and sends the person to the bare site, so the invite never
 * reaches "Set password". A value that is not an http(s) address counts as
 * not configured.
 */
export function configuredPortalUrl(raw: string | undefined = process.env.NEXT_PUBLIC_PORTAL_URL): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function getPortalOrigin(request: Request): string {
  return configuredPortalUrl() ?? new URL(request.url).origin;
}

export function getPortalBaseUrl(): string {
  return configuredPortalUrl() ?? "http://localhost:3000";
}

export function getInviteRedirectUrl(request: Request): string {
  return `${getPortalOrigin(request)}/auth/callback`;
}

export function getInviteRedirectUrlFromEnv(): string {
  return `${getPortalBaseUrl()}/auth/callback`;
}
