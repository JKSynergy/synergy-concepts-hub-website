import { NextRequest, NextResponse } from "next/server";
import { pdf } from "@react-pdf/renderer";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/security/access";
import { canUseBusinessDevelopment, isFinance } from "@/lib/security/roles";
import ProposalPDF from "@/lib/pdf/proposal-template";
import { buildProposalPdf, proposalFileName, type ProposalPdfInput } from "@/lib/pdf/proposal-doc";
import { brandAssets } from "@/lib/pdf/brand-assets";
import { preparePdfFonts } from "@/lib/pdf/pdf-theme";

// PDF of one proposal version (Client Acquisition, Phase 6, plan §11). Admin and staff may
// download any version; finance only the accepted version of an accepted proposal (the
// database decides, in record_proposal_download). Everyone else gets 404. The download is
// audited before the PDF is built (R11). Every read runs as the signed-in user, so RLS
// applies. An approved version is rebuilt from its frozen data, so it is the same every time.
const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const vParam = req.nextUrl.searchParams.get("version");
  if (!isUuid(id) || (vParam !== null && !/^[1-9]\d{0,3}$/.test(vParam))) return NOT_FOUND();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = me && !me.archived_at ? me.role : null;
  if (!canUseBusinessDevelopment(role) && !isFinance(role)) return NOT_FOUND();

  const { data: p } = await supabase.from("proposals")
    .select("id, reference, doc_type, title, business, currency, status, current_version, accepted_version, organization_id, contact_id")
    .eq("id", id).maybeSingle();
  if (!p) return NOT_FOUND();
  const versionNo = vParam ? Number(vParam) : isFinance(role) ? p.accepted_version : p.current_version;
  if (!versionNo) return NOT_FOUND();

  // Audited first; refuses finance for anything but the accepted version.
  const { error: auditError } = await supabase.rpc("record_proposal_download", { p_id: id, p_version: versionNo });
  if (auditError) return NOT_FOUND();

  const { data: v } = await supabase.from("proposal_versions").select("*").eq("proposal_id", id).eq("version", versionNo).maybeSingle();
  if (!v) return NOT_FOUND();
  const [{ data: lines }, { data: org }, { data: contact }] = await Promise.all([
    supabase.from("proposal_items").select("section, description, detail, quantity, unit, unit_price, kind, position").eq("version_id", v.id).order("position"),
    supabase.from("organizations").select("name, district").eq("id", p.organization_id).maybeSingle(),
    p.contact_id
      ? supabase.from("organization_contacts").select("full_name, job_title, email").eq("id", p.contact_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const doc = buildProposalPdf({
    proposal: p, version: v, lines: lines ?? [], organisation: org ?? null, contact: contact ?? null,
  } as ProposalPdfInput);
  await preparePdfFonts();
  const assets = brandAssets();
  const blob = await pdf(ProposalPDF({ doc, logoSrc: assets.logo, signatureSrc: assets.signature })).toBlob();
  const buffer = Buffer.from(await blob.arrayBuffer());
  return new NextResponse(buffer, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${proposalFileName(p.reference, versionNo, doc.draft)}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
