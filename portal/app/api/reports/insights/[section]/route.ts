import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment } from "@/lib/security/roles";
import { todayInKampala } from "@/lib/sales-leads/dates";
import { parseFilters } from "@/lib/insights/filters";
import { toCsv } from "@/lib/insights/csv";
import type { ReportRow } from "@/lib/insights/format";
import {
  ADMIN_ONLY_SECTIONS, auditFilters, exportFileName, isSectionKey, sectionCall, sectionCsv, type StageRateRow,
} from "@/lib/insights/sections";

// CSV exports of the Insights sections (Client Acquisition, Phase 7, plan §10; Q6).
// Admin and staff only (finance and clients get 404, signed out 401). The export is audited
// by record_report_export BEFORE the file is built; if the audit fails, no file is sent.
// Everything runs as the signed-in user, so RLS applies; no service key is used.
const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(req: NextRequest, { params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!isSectionKey(section)) return NOT_FOUND();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = me && !me.archived_at ? me.role : null;
  if (!canUseBusinessDevelopment(role)) return NOT_FOUND();
  const isAdmin = canAdministerBusinessDevelopment(role);
  if (ADMIN_ONLY_SECTIONS.includes(section) && !isAdmin) return NOT_FOUND();

  const sp = Object.fromEntries(req.nextUrl.searchParams.entries());
  const filters = parseFilters(sp, todayInKampala(), isAdmin);
  if (filters.error) return NextResponse.json({ error: filters.error }, { status: 400 });

  const { error: auditError } = await supabase.rpc("record_report_export", {
    p_report: section, p_filters: auditFilters(section, filters),
  });
  if (auditError) return NOT_FOUND();

  const { fn, args } = sectionCall(section, filters);
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return NextResponse.json({ error: "The report could not be built" }, { status: 500 });

  const { headers, rows } = sectionCsv(section, (data ?? []) as ReportRow[] | StageRateRow[], filters);
  return new NextResponse(toCsv(headers, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFileName(section, filters)}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
