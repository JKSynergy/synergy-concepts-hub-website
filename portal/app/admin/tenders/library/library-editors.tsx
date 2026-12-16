"use client";

// Company document library editors. Administrators only; the server actions check again.
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { createClient as createBrowserSupabase } from "@/lib/supabase/client";
import { BUSINESS_UNITS } from "@/lib/business-units";
import { archiveLibraryDocument, prepareLibraryUpload, registerLibraryUpload, updateLibraryDocument } from "@/lib/actions/tenders";
import { ACCEPT_ATTR, BUCKET, LIBRARY_TYPES } from "@/lib/tenders/vocab";

type Doc = { id: string; doc_type: string; title: string; business: string | null; issued_on: string | null; expires_on: string | null };

function Shell({ title, trigger, triggerClass, intro, open, setOpen, busy, error, submitLabel, onSubmit, children }: {
  title: string; trigger: string; triggerClass: string; intro?: ReactNode; open: boolean; setOpen: (v: boolean) => void;
  busy: boolean; error: string; submitLabel: string; onSubmit: (f: HTMLFormElement) => void; children: ReactNode;
}) {
  const id = `dlg-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <>
      <button type="button" className={triggerClass} onClick={() => setOpen(true)}>{trigger}</button>
      {open && (
        <Dialog onClose={() => setOpen(false)} labelledBy={id} maxWidth={640}>
          <>
            <h3 id={id}>{title}</h3>
            {intro ? <div className="ux-desc">{intro}</div> : null}
            <form style={{ marginTop: 20 }} onSubmit={(e) => { e.preventDefault(); onSubmit(e.currentTarget); }}>
              {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
              <div className="ux-formgrid">{children}</div>
              <div className="ux-dialog-actions">
                <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOpen(false)}>Cancel</button>
                <button type="submit" className="ux-btn ux-btn--primary" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
              </div>
            </form>
          </>
        </Dialog>
      )}
    </>
  );
}

const read = (f: HTMLFormElement) => Object.fromEntries([...new FormData(f).entries()].filter(([, v]) => typeof v === "string")) as Record<string, string>;

export function LibraryUploadButton({ versionOf }: { versionOf?: Doc }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const { toast } = useFeedback();
  async function submit(form: HTMLFormElement) {
    if (!file) return setError("Choose a file.");
    const meta: Record<string, unknown> = read(form);
    if (versionOf) meta.version_of = versionOf.id;
    setBusy(true); setError("");
    const prep = await prepareLibraryUpload({ name: file.name, size: file.size, type: file.type });
    if (!prep.upload) { setBusy(false); return setError(prep.error ?? "The upload could not be prepared."); }
    const { error: upErr } = await createBrowserSupabase().storage.from(BUCKET).uploadToSignedUrl(prep.upload.path, prep.upload.token, file, { contentType: file.type });
    if (upErr) { setBusy(false); return setError("The upload failed. Check the file and try again."); }
    const reg = await registerLibraryUpload({ path: prep.upload.path, documentId: prep.upload.documentId, name: file.name, type: file.type }, meta);
    setBusy(false);
    if (reg.error) return setError(reg.error);
    toast(versionOf ? "New version added." : "Document added.");
    setOpen(false); setFile(null); router.refresh();
  }
  return (
    <Shell title={versionOf ? `Renew ${versionOf.title}` : "Add company document"} trigger={versionOf ? "Upload new version" : "Add document"}
      triggerClass={versionOf ? "ux-textbtn" : "ux-btn ux-btn--primary"} open={open} setOpen={setOpen} busy={busy} error={error} onSubmit={submit}
      submitLabel="Upload"
      intro={versionOf ? "The new version becomes current. Tenders that already attached the earlier version keep it." :
        "PDF, Word, Excel, PowerPoint, JPEG or PNG, up to 20 MB. Stored privately and checked by type and signature; not scanned for viruses."}>
      <label className="ux-field ux-full"><span>File</span><input type="file" className="ux-input" accept={ACCEPT_ATTR} required onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      {versionOf ? null : (
        <>
          <label className="ux-field"><span>Type</span><select name="doc_type" className="ux-input ux-select" required defaultValue="">
            <option value="">Choose</option>{LIBRARY_TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="ux-field"><span>Belongs to</span><select name="business" className="ux-input ux-select" defaultValue="group">
            <option value="group">The group</option>{BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}</select></label>
        </>
      )}
      <label className="ux-field ux-full"><span>Title</span><input name="title" className="ux-input" required minLength={3} maxLength={200} defaultValue={versionOf?.title ?? ""} /></label>
      <label className="ux-field"><span>Issued on (optional)</span><input type="date" name="issued_on" className="ux-input" /></label>
      <label className="ux-field"><span>Expires on (optional)</span><input type="date" name="expires_on" className="ux-input" /></label>
    </Shell>
  );
}

function useRun() {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const run = (fn: () => Promise<{ error?: string }>, ok: string, close: () => void) => {
    setError("");
    start(async () => { const r = await fn(); if (r.error) return setError(r.error); toast(ok); close(); router.refresh(); });
  };
  return { busy, error, run };
}

export function LibraryEditButton({ doc }: { doc: Doc }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useRun();
  return (
    <Shell title="Edit company document" trigger="Edit" triggerClass="ux-textbtn" open={open} setOpen={setOpen} busy={busy} error={error} submitLabel="Save"
      onSubmit={(f) => run(() => updateLibraryDocument(doc.id, read(f)), "Saved.", () => setOpen(false))}>
      <label className="ux-field ux-full"><span>Title</span><input name="title" className="ux-input" required minLength={3} maxLength={200} defaultValue={doc.title} /></label>
      <label className="ux-field"><span>Issued on</span><input type="date" name="issued_on" className="ux-input" defaultValue={doc.issued_on ?? ""} /></label>
      <label className="ux-field"><span>Expires on</span><input type="date" name="expires_on" className="ux-input" defaultValue={doc.expires_on ?? ""} /></label>
    </Shell>
  );
}

export function LibraryArchiveButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useRun();
  return (
    <Shell title="Archive company document" trigger="Archive" triggerClass="ux-textbtn" open={open} setOpen={setOpen} busy={busy} error={error} submitLabel="Archive"
      intro="The record and file are kept. Tenders that attached it keep their copy."
      onSubmit={(f) => run(() => archiveLibraryDocument(id, read(f).reason), "Archived.", () => setOpen(false))}>
      <label className="ux-field ux-full"><span>Reason</span><textarea name="reason" className="ux-input" rows={3} required minLength={5} maxLength={2000} /></label>
    </Shell>
  );
}
