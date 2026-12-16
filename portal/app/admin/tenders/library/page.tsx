import Link from "next/link";
import { EmptyState, PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { businessLabel } from "@/lib/business-units";
import { libraryTypeLabel } from "@/lib/tenders/vocab";
import { expiryState, formatDay, formatMoment, todayInKampala } from "@/lib/tenders/dates";
import { DownloadButton } from "../tender-editors";
import { LibraryArchiveButton, LibraryEditButton, LibraryUploadButton } from "./library-editors";

export const metadata = { title: "Company documents" };

export default async function LibraryPage() {
  const { supabase, isAdmin } = await requireBusinessDevelopment();
  const [people, { data }] = await Promise.all([
    loadTeam(supabase),
    supabase.from("company_documents").select("id, doc_type, title, business, issued_on, expires_on, version_no, version_of, superseded_at, archived_at, archive_reason, original_name, size_bytes, uploaded_by, uploaded_at").order("doc_type").order("uploaded_at", { ascending: false }),
  ]);
  const who = new Map(people.map((p) => [p.id, p.name]));
  const rows = data ?? [];
  const today = todayInKampala(new Date());
  const current = rows.filter((d) => !d.superseded_at && !d.archived_at);
  const older = rows.filter((d) => d.superseded_at && !d.archived_at);
  const archived = rows.filter((d) => d.archived_at);
  const expiring = current.filter((d) => { const e = expiryState(d.expires_on, today); return e && e.tone !== "ok"; }).length;

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/tenders" className="ux-back">← Tenders and RFQs</Link>
      <PageHeader eyebrow="Tenders and RFQs" title="Company documents"
        description="Registration, tax and compliance documents reused across tenders. Each belongs to the group or to one business."
        actions={isAdmin ? <LibraryUploadButton /> : undefined} />
      {!isAdmin ? <div className="ux-notice">You can view and download these documents. Only an administrator adds, renews or archives them.</div> : null}
      {expiring ? <div className="ux-notice ux-overdue">{expiring} document(s) have expired or expire within 30 days.</div> : null}

      <Section title={`Current (${current.length})`}>
        {current.length === 0 ? <EmptyState title="No company documents yet">{isAdmin ? "Add the registration certificate, TIN, tax clearance and other documents tenders usually ask for." : "An administrator adds them."}</EmptyState> : (
          <div>
            {current.map((d) => {
              const e = expiryState(d.expires_on, today);
              return (
                <div key={d.id} className="ux-row ux-row--plain">
                  <span className="ux-row-main">
                    {d.title}{d.version_no > 1 ? ` · v${d.version_no}` : ""}
                    <small>{libraryTypeLabel(d.doc_type)} · {d.business ? businessLabel(d.business) : "Group"}
                      {d.issued_on ? ` · issued ${formatDay(d.issued_on)}` : ""}{d.expires_on ? ` · expires ${formatDay(d.expires_on)}` : " · no expiry"}
                      {` · ${who.get(d.uploaded_by ?? "") ?? "Unknown"}, ${formatMoment(d.uploaded_at)}`}</small>
                  </span>
                  <span className="ux-row-end" style={{ display: "inline-flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {e && e.tone !== "ok" ? <StatusMark tone={e.tone === "expired" ? "danger" : "warning"}>{e.text}</StatusMark> : null}
                    <DownloadButton kind="library" id={d.id} />
                    {isAdmin ? <><LibraryEditButton doc={d} /><LibraryUploadButton versionOf={d} /><LibraryArchiveButton id={d.id} /></> : null}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      {older.length ? (
        <Section title={`Earlier versions (${older.length})`}>
          {older.map((d) => (
            <div key={d.id} className="ux-row ux-row--plain">
              <span className="ux-row-main">{d.title} · v{d.version_no}<small>{libraryTypeLabel(d.doc_type)} · superseded {formatMoment(d.superseded_at)}</small></span>
              <span className="ux-row-end"><DownloadButton kind="library" id={d.id} /></span>
            </div>
          ))}
        </Section>
      ) : null}

      {archived.length ? (
        <Section title={`Archived (${archived.length})`}>
          {archived.map((d) => (
            <div key={d.id} className="ux-row ux-row--plain">
              <span className="ux-row-main">{d.title} · v{d.version_no}<small>Archived {formatMoment(d.archived_at)} · {d.archive_reason}</small></span>
              <span className="ux-row-end"><DownloadButton kind="library" id={d.id} /></span>
            </div>
          ))}
        </Section>
      ) : null}
      <p className="ux-muted" style={{ fontSize: 12 }}>Files are private and never deleted. They are not scanned for viruses. Each download is recorded.</p>
    </div>
  );
}
