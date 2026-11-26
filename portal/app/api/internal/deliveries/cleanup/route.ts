/**
 * GET|POST /api/internal/deliveries/cleanup
 *
 * Daily job (Vercel Cron). Removes from R2 the files of deliveries that have
 * expired (30 days after publishing, unless extended), uploads abandoned for
 * more than 7 days, and deliveries an administrator deleted. The database
 * records are kept and marked expired.
 *
 * Authentication: `Authorization: Bearer <CRON_SECRET>`. Fails closed when no
 * secret is configured. Accepts no identifiers from the request.
 */

import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { r2Config } from "@/lib/delivery/r2";
import { findDeliveriesToPurge, purgeDeliveryStorage } from "@/lib/delivery/purge";

export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token.length > 0 && token === expected;
}

async function handler(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const cfg = r2Config();
  if (!cfg) return NextResponse.json({ ok: true, skipped: "R2 not configured" });

  const admin = createAdminClient();
  const due = await findDeliveriesToPurge(admin);
  let purged = 0;
  let objects = 0;
  const failed: string[] = [];
  for (const d of due) {
    try {
      objects += await purgeDeliveryStorage(admin, cfg, d);
      purged++;
    } catch (e) {
      console.error("delivery purge failed", d.id, e instanceof Error ? e.message : e);
      failed.push(d.id);
    }
  }
  return NextResponse.json({ ok: failed.length === 0, purged, objects, failed: failed.length });
}

export { handler as GET, handler as POST };
