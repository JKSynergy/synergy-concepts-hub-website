"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addDeliveryFiles,
  completeDeliveryFile,
  createGallery,
  deleteDelivery,
  extendDelivery,
  finishDelivery,
  getDeliveryZipLink,
  prepareDeliveryFile,
  resumeDelivery,
  setDeliveryVisibility,
  startDelivery,
  type StartedFile,
} from "@/lib/actions/deliveries";
import { formatBytes, validateDeliveryFiles } from "@/lib/delivery/rules";
import {
  filesFromDrop,
  filesFromInput,
  topFolderName,
  uploadFiles,
  type FileState,
  type PickedFile,
} from "@/lib/delivery/uploader";
import type { Delivery, DeliveryAlbum } from "@/lib/types";
import { PayToDownload } from "@/components/pay-to-download";
import { publishedMessage, type EmailedStatus } from "@/lib/delivery/notice-text";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { EmptyState, Section, StatusMark, money, type Tone } from "@/components/ux/primitives";

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function statusOf(d: Delivery): { tone: Tone; label: string } {
  if (d.status === "uploading") return { tone: "warning", label: "Upload not finished" };
  if (d.status === "expired") return { tone: "neutral", label: "Expired, files removed" };
  if (!d.is_visible_to_client) return { tone: "neutral", label: "Hidden from client" };
  return { tone: "success", label: d.expires_at ? `Visible until ${fmtDate(d.expires_at)}` : "Visible to client" };
}

export default function DeliveriesSection({
  projectId,
  deliveries,
  isStaff,
  canManage,
  isAdmin,
  configured,
}: {
  projectId: string;
  deliveries: Delivery[];
  isStaff: boolean;
  canManage: boolean;
  isAdmin: boolean;
  configured: boolean;
}) {
  const [uploadFor, setUploadFor] = useState<{ resumeId?: string } | null>(null);
  const visible = isStaff ? deliveries : deliveries.filter((d) => d.status === "ready");
  if (!isStaff && visible.length === 0) return null;

  return (
    <Section
      title={isStaff ? "Photo and video deliveries" : "Your photos and videos"}
      aside={
        isStaff && canManage && configured ? (
          <button type="button" className="ux-textbtn" onClick={() => setUploadFor({})} data-action="new-delivery">
            New gallery
          </button>
        ) : undefined
      }
    >
      {isStaff && !configured && (
        <div className="ux-notice" style={{ marginTop: 16 }}>
          Delivery storage is not set up yet. Add the R2 settings to the portal to upload folders here.
        </div>
      )}
      {visible.length === 0 ? (
        <EmptyState title="No deliveries yet">
          Drag in a whole folder of finished photos or videos. The client views them as a gallery and downloads once the project is paid.
        </EmptyState>
      ) : (
        visible.map((d) => (
          <DeliveryRow
            key={d.id}
            projectId={projectId}
            delivery={d}
            isStaff={isStaff}
            canManage={canManage}
            isAdmin={isAdmin}
            galleryHref={`/${isStaff ? "admin" : "client"}/projects/${projectId}/gallery/${d.id}`}
            payHref={d.lock.payInvoiceId ? `/client/invoices/${d.lock.payInvoiceId}` : null}
            onResume={() => setUploadFor({ resumeId: d.id })}
          />
        ))
      )}
      {uploadFor && (
        <UploadDialog
          projectId={projectId}
          resumeId={uploadFor.resumeId}
          galleryHref={(id) => `/admin/projects/${projectId}/gallery/${id}`}
          onClose={() => setUploadFor(null)}
        />
      )}
    </Section>
  );
}

// ── One delivery (a row with its cover; the gallery has its own page) ─────

function DeliveryRow({
  projectId,
  delivery: d,
  isStaff,
  canManage,
  isAdmin,
  galleryHref,
  payHref,
  onResume,
}: {
  projectId: string;
  delivery: Delivery;
  isStaff: boolean;
  canManage: boolean;
  isAdmin: boolean;
  galleryHref: string;
  payHref: string | null;
  onResume: () => void;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [busy, setBusy] = useState<string | null>(null);
  const [zipParts, setZipParts] = useState<string[] | null>(null);
  const status = statusOf(d);
  const openable = d.status === "ready" || (isStaff && d.status === "uploading" && d.uploaded_count > 0);
  const count = d.status === "ready" ? d.file_count : d.uploaded_count + d.pending_count;
  const bytes = d.status === "ready" ? d.total_bytes : d.all_bytes;

  async function run(key: string, fn: () => Promise<{ error?: string; emailed?: EmailedStatus }>, ok: string) {
    setBusy(key);
    const res = await fn();
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast(key === "publish" && ok === "Delivery published" ? publishedMessage(res.emailed, "Delivery published") : ok);
      router.refresh();
    }
  }

  async function togglePublish() {
    const publish = !d.is_visible_to_client;
    const yes = await askConfirm({
      title: publish ? "Publish this delivery?" : "Hide this delivery from the client?",
      body: publish
        ? `The client can view ${d.file_count} file(s) for 30 days${d.expires_at && new Date(d.expires_at) > new Date() ? ` (until ${fmtDate(d.expires_at)})` : ""}. Downloads open once the project's invoices are paid. After 30 days the files are removed from storage.`
        : "The client and anyone with a share link will no longer see these files.",
      confirmLabel: publish ? "Publish" : "Hide from client",
      destructive: !publish,
    });
    if (yes) await run("publish", () => setDeliveryVisibility(projectId, d.id, publish), publish ? "Delivery published" : "Delivery hidden");
  }

  async function remove() {
    const yes = await askConfirm({
      title: "Delete this delivery?",
      body: `${count} file(s) (${formatBytes(bytes)}) will be removed from storage. This cannot be undone.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (yes) await run("delete", () => deleteDelivery(projectId, d.id), "Delivery deleted");
  }

  async function downloadAll() {
    setBusy("zip");
    const res = await getDeliveryZipLink(d.id);
    setBusy(null);
    if (res.error || !res.urls?.length) toast(res.error ?? "Could not prepare the download", "error");
    else if (res.urls.length === 1) window.location.assign(res.urls[0]);
    else setZipParts(res.urls);
  }

  const cover = d.cover_url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={d.cover_url} alt="" loading="lazy" />
  ) : (
    <span className="ux-drow-nocover" aria-hidden="true" />
  );

  return (
    <article className="ux-drow" aria-labelledby={`dl-${d.id}`}>
      {openable ? (
        <a className="ux-drow-cover" href={galleryHref} tabIndex={-1} aria-hidden="true">{cover}</a>
      ) : (
        <span className="ux-drow-cover">{cover}</span>
      )}
      <div className="ux-drow-body">
        <h3 id={`dl-${d.id}`}>
          {openable ? <a href={galleryHref}>{d.title}</a> : d.title}
        </h3>
        <p className="ux-muted">
          {count.toLocaleString()} files · {formatBytes(bytes)}
          {!isStaff && d.expires_at && <> · Available until {fmtDate(d.expires_at)}</>}
        </p>
        {isStaff ? (
          <p className="ux-drow-status">
            <StatusMark tone={status.tone}>{status.label}</StatusMark>
            {d.status === "uploading" && <span className="ux-muted"> · {d.uploaded_count} of {count} uploaded</span>}
            {d.status === "ready" && d.lock.issued === false && !d.downloads_unlocked && (
              <span className="ux-muted"> · No invoice linked to this project</span>
            )}
            {d.status === "ready" && (
              <span className="ux-muted">
                {" "}· Downloads {d.lock.cleared ? "open (invoices cleared)" : d.downloads_unlocked ? "allowed early" : "locked until paid"}
                {d.favourites > 0 && <> · {d.favourites} client favourite{d.favourites === 1 ? "" : "s"}</>}
              </span>
            )}
          </p>
        ) : (
          !d.lock.canDownload && (
            <p className="ux-drow-status ux-muted">Previews only. Downloads open once the project balance is paid.</p>
          )
        )}
        <div className="ux-rowactions" style={{ marginTop: 12 }}>
          {openable && <a className="ux-btn ux-btn--secondary" href={galleryHref} data-action="open-gallery">Open gallery</a>}
          {d.status === "ready" && d.lock.canDownload && (
            <button type="button" className="ux-btn ux-btn--primary" onClick={downloadAll} disabled={busy === "zip"} data-action="download-all">
              {busy === "zip" ? "Preparing…" : "Download all"}
            </button>
          )}
          {!isStaff && !d.lock.canDownload && payHref && (
            <PayToDownload lock={d.lock} returnTo={`/client/projects/${d.project_id}/gallery/${d.id}`} />
          )}
          {isStaff && canManage && (d.status === "uploading" || (d.status === "ready" && d.pending_count > 0)) && (
            <button type="button" className="ux-textbtn" onClick={onResume}>
              Continue upload{d.status === "ready" ? ` (${d.pending_count} waiting)` : ""}
            </button>
          )}
          {isStaff && canManage && d.status === "ready" && (
            <>
              <button
                type="button"
                className={`ux-textbtn${d.is_visible_to_client ? " ux-textbtn--danger" : ""}`}
                onClick={togglePublish}
                disabled={busy !== null}
                data-action={d.is_visible_to_client ? "unpublish-delivery" : "publish-delivery"}
              >
                {busy === "publish" ? "Saving…" : d.is_visible_to_client ? "Unpublish" : "Publish"}
              </button>
              {d.is_visible_to_client && (
                <button type="button" className="ux-textbtn" disabled={busy !== null} onClick={() => run("extend", () => extendDelivery(projectId, d.id, 30), "Extended by 30 days")}>
                  {busy === "extend" ? "Saving…" : "Extend 30 days"}
                </button>
              )}
            </>
          )}
          {isStaff && isAdmin && d.status !== "expired" && (
            <button type="button" className="ux-textbtn ux-textbtn--danger" onClick={remove} disabled={busy !== null}>
              {busy === "delete" ? "Deleting…" : "Delete"}
            </button>
          )}
        </div>
      </div>

      {zipParts && (
        <Dialog onClose={() => setZipParts(null)} labelledBy={`zp-${d.id}`}>
          <h3 id={`zp-${d.id}`}>Download all, in {zipParts.length} parts</h3>
          <p className="ux-muted" style={{ marginTop: 8 }}>This delivery is large, so it comes as {zipParts.length} zip files. Download each one.</p>
          <ul style={{ marginTop: 16, display: "grid", gap: 10 }}>
            {zipParts.map((u, i) => (
              <li key={u}><a className="ux-btn ux-btn--secondary" href={u}>Part {i + 1} of {zipParts.length}</a></li>
            ))}
          </ul>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setZipParts(null)}>Close</button>
          </div>
        </Dialog>
      )}
    </article>
  );
}

// ── Upload dialog ───────────────────────────────────────────────────────────

type Phase = "pick" | "review" | "uploading" | "finishing" | "done";

/** Adding to an existing gallery: which one, its albums, and the album chosen to start with. */
export type AddTarget = {
  deliveryId: string;
  title: string;
  albums: DeliveryAlbum[];
  albumId: string | null | "auto";
  published: boolean;
};

export function UploadDialog({
  projectId,
  resumeId,
  add,
  galleryHref,
  onClose,
}: {
  projectId: string;
  resumeId?: string;
  add?: AddTarget;
  galleryHref?: (deliveryId: string) => string;
  onClose: () => void;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [albumId, setAlbumId] = useState<string | null | "auto">(add?.albumId ?? "auto");
  const [emptyTitle, setEmptyTitle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [phase, setPhase] = useState<Phase>("pick");
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [title, setTitle] = useState("");
  const [publish, setPublish] = useState(true);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [resume, setResume] = useState<{ title: string; files: StartedFile[] } | null>(null);
  const [deliveryId, setDeliveryId] = useState<string | null>(resumeId ?? null);
  const [batchStarted, setBatchStarted] = useState(false);
  const [states, setStates] = useState<Record<string, { state: FileState; error?: string }>>({});
  const [uploaded, setUploaded] = useState(0);
  const [retries, setRetries] = useState(0);
  const startedRef = useRef<{ started: StartedFile; file: File }[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!resumeId) return;
    resumeDelivery(resumeId).then((r) => {
      if (r.error) setError(r.error);
      else setResume({ title: r.title ?? "", files: r.files ?? [] });
    });
  }, [resumeId]);

  // Warn before the tab closes while files are still going up.
  useEffect(() => {
    if (phase !== "uploading" && phase !== "finishing") return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase]);

  const check = useMemo(
    () => validateDeliveryFiles(picked.map((p) => ({ relativePath: p.relativePath, size: p.file.size }))),
    [picked]
  );

  // For a resumed delivery: match the re-selected folder against what is still
  // missing, by path, or by file name and size (files added into an album are
  // stored under the album's name).
  const resumeMatch = useMemo(() => {
    if (!resume) return null;
    const byPath = new Map(picked.map((p) => [p.relativePath.toLowerCase(), p.file]));
    const byName = new Map<string, File | null>();
    for (const p of picked) {
      const k = `${p.file.name.toLowerCase()}|${p.file.size}`;
      byName.set(k, byName.has(k) ? null : p.file); // ambiguous names do not match
    }
    const items: { started: StartedFile; file: File }[] = [];
    let missing = 0;
    for (const s of resume.files) {
      let f = byPath.get(s.relativePath.toLowerCase());
      if (!f || f.size !== s.size) f = byName.get(`${(s.relativePath.split("/").pop() ?? "").toLowerCase()}|${s.size}`) ?? undefined;
      if (f && f.size === s.size) items.push({ started: s, file: f });
      else missing++;
    }
    return { items, missing };
  }, [resume, picked]);

  const accept = useCallback((files: PickedFile[]) => {
    setError("");
    setPicked(files);
    if (!resumeId && !add) setTitle((t) => t || topFolderName(files));
    setPhase("review");
  }, [resumeId, add]);

  async function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    setReading(true);
    try {
      accept(await filesFromDrop(e.dataTransfer));
    } catch {
      setError("That folder could not be read. Try choosing it with the button instead.");
    } finally {
      setReading(false);
    }
  }

  const totalBytes = resumeMatch
    ? resumeMatch.items.reduce((a, i) => a + i.file.size, 0)
    : check.files.reduce((a, f) => a + f.size, 0);
  const failedCount = Object.values(states).filter((s) => s.state === "failed").length;
  const doneCount = Object.values(states).filter((s) => s.state === "done").length;

  async function runUpload(items: { started: StartedFile; file: File }[], id: string) {
    setPhase("uploading");
    setError("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const base = startedRef.current.filter((i) => !items.includes(i)).reduce((a, i) => a + (states[i.started.id]?.state === "done" ? i.file.size : 0), 0);
    const result = await uploadFiles(
      items,
      {
        prepare: (fileId) => prepareDeliveryFile(id, fileId).then((r) => (r.error ? { error: r.error } : { prepared: r.prepared })),
        complete: (fileId, info) => completeDeliveryFile(id, fileId, info),
        onFile: (fileId, state, err) => setStates((s) => ({ ...s, [fileId]: { state, error: err } })),
        onBytes: (n) => setUploaded(base + n),
        onRetry: () => setRetries((r) => r + 1),
      },
      ctrl.signal
    );
    if (ctrl.signal.aborted) return;
    if (result.failed > 0) {
      setPhase("review");
      setError(`${result.failed} file(s) could not be uploaded. Check your connection and choose Retry failed files.`);
      return;
    }
    setPhase("finishing");
    const fin = await finishDelivery(id, { publish: publish && !add?.published });
    if (fin.error) {
      setPhase("review");
      setError(fin.error);
      return;
    }
    setPhase("done");
    toast(fin.published ? publishedMessage(fin.emailed, "Uploaded and published") : "Uploaded");
    router.refresh();
  }

  async function createEmpty(e: React.FormEvent) {
    e.preventDefault();
    if (!emptyTitle?.trim()) return;
    setCreating(true);
    const res = await createGallery(projectId, emptyTitle);
    setCreating(false);
    if (res.error || !res.deliveryId) return setError(res.error ?? "Could not create the gallery");
    toast("Gallery created. Add albums, then upload into each one.");
    onClose();
    if (galleryHref) router.push(galleryHref(res.deliveryId));
    else router.refresh();
  }

  async function start() {
    setError("");
    if (resumeMatch && deliveryId) {
      if (resumeMatch.items.length === 0) {
        setError("None of the missing files are in that folder. Choose the same folder you started with.");
        return;
      }
      startedRef.current = resumeMatch.items;
      await runUpload(resumeMatch.items, deliveryId);
      return;
    }
    if ((deliveryId && !add) || batchStarted) {
      // Already created in this dialog (for example, finishing failed): send
      // whatever is not done yet, then finish. Never create a second delivery.
      await runUpload(startedRef.current.filter((i) => states[i.started.id]?.state !== "done"), deliveryId!);
      return;
    }
    if (check.files.length === 0) {
      setError(check.problems[0] ?? "Choose a folder first");
      return;
    }
    const byPath = new Map(picked.map((p) => [p.relativePath, p.file]));
    if (add) {
      setPhase("uploading");
      const res = await addDeliveryFiles(add.deliveryId, {
        albumId,
        files: check.files.map((f) => ({ relativePath: f.relativePath, size: f.size })),
      });
      if (res.error || !res.files) {
        setPhase("review");
        setError(res.error ?? "Could not start the upload");
        return;
      }
      if (res.skipped) toast(`${res.skipped} file(s) are already in this gallery and were skipped`);
      setBatchStarted(true);
      setDeliveryId(add.deliveryId);
      const items = res.files.map((s) => ({ started: s, file: byPath.get(s.sourcePath ?? s.relativePath)! })).filter((i) => i.file);
      startedRef.current = items;
      await runUpload(items, add.deliveryId);
      return;
    }
    setPhase("uploading");
    const res = await startDelivery(projectId, {
      title,
      files: check.files.map((f) => ({ relativePath: f.relativePath, size: f.size })),
    });
    if (res.error || !res.deliveryId || !res.files) {
      setPhase("review");
      setError(res.error ?? "Could not start the upload");
      return;
    }
    const newId = res.deliveryId;
    setDeliveryId(newId);
    const items = res.files
      .map((s) => ({ started: s, file: byPath.get(s.relativePath)! }))
      .filter((i) => i.file);
    startedRef.current = items;
    await runUpload(items, newId);
  }

  async function retryFailed() {
    if (!deliveryId) return;
    const items = startedRef.current.filter((i) => states[i.started.id]?.state === "failed");
    await runUpload(items, deliveryId);
  }

  function close() {
    if (phase === "uploading" || phase === "finishing") {
      abortRef.current?.abort();
      toast("Upload paused. Use Continue upload on the delivery to finish it.");
      router.refresh();
    }
    onClose();
  }

  const fileCount = resumeMatch ? resumeMatch.items.length : check.files.length;
  const targetName =
    add && albumId && albumId !== "auto" ? add.albums.find((a) => a.id === albumId)?.name ?? null : null;
  const pct = totalBytes > 0 ? Math.min(100, Math.floor((uploaded / totalBytes) * 100)) : 0;

  return (
    <Dialog onClose={close} labelledBy="up-title" maxWidth={680} dismissible={phase === "pick" || phase === "review" || phase === "done"}>
      <h3 id="up-title">
        {resumeId
          ? `Continue upload${resume ? `: ${resume.title}` : ""}`
          : add
            ? targetName
              ? `Upload to ${targetName}`
              : `Add to ${add.title}`
            : "New gallery"}
      </h3>
      {error && <div className="ux-notice ux-notice--error" style={{ marginTop: 16 }}>{error}</div>}

      {!resumeId && !add && phase === "pick" && emptyTitle !== null && (
        <form onSubmit={createEmpty} style={{ marginTop: 20 }}>
          <label className="ux-field">
            <span>Gallery title the client will see</span>
            <input className="ux-input" autoFocus value={emptyTitle} maxLength={180} onChange={(e) => setEmptyTitle(e.target.value)} placeholder="Juliet's Kukyala" />
          </label>
          <p className="ux-muted" style={{ marginTop: 8 }}>
            The gallery opens empty. Create albums there (Ceremony, Reception, Highlights, Feature film…), then upload into each one.
          </p>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setEmptyTitle(null)}>Back</button>
            <button type="submit" className="ux-btn ux-btn--primary" disabled={creating || !emptyTitle.trim()} data-action="create-empty-gallery">
              {creating ? "Creating…" : "Create gallery"}
            </button>
          </div>
        </form>
      )}

      {(phase === "pick" || phase === "review") && emptyTitle === null && (
        <div
          className={`ux-dz${dragging ? " is-over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <p className="ux-dz-title">{reading ? "Reading folder…" : "Drag a folder here"}</p>
          <p className="ux-muted">
            {resumeId
              ? "Choose the same folder you started with. Only the files still missing are sent."
              : add
                ? targetName
                  ? `Everything you choose goes into ${targetName}.`
                  : "Photos, videos, audio and PDFs."
                : "Photos, videos, audio and PDFs. Subfolders become albums. Up to 3,000 files."}
          </p>
          <p style={{ marginTop: 12 }}>
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => folderInput.current?.click()}>Choose folder</button>{" "}
            <button type="button" className="ux-textbtn" onClick={() => fileInput.current?.click()}>or choose files</button>
          </p>
          <input
            ref={folderInput}
            type="file"
            hidden
            multiple
            // @ts-expect-error: non-standard attribute supported by all current browsers
            webkitdirectory=""
            onChange={(e) => accept(filesFromInput(e.target.files))}
          />
          <input ref={fileInput} type="file" hidden multiple onChange={(e) => accept(filesFromInput(e.target.files))} />
        </div>
      )}

      {!resumeId && !add && phase === "pick" && emptyTitle === null && (
        <p className="ux-muted" style={{ marginTop: 14 }}>
          Want to upload album by album?{" "}
          <button type="button" className="ux-textbtn" onClick={() => setEmptyTitle("")} data-action="start-empty-gallery">
            Create an empty gallery first
          </button>
        </p>
      )}

      {phase === "review" && (
        <div style={{ marginTop: 20 }}>
          <p>
            <b>{fileCount.toLocaleString()} file(s)</b>, {formatBytes(totalBytes)}
            {resumeMatch && resumeMatch.missing > 0 && (
              <span className="ux-muted"> · {resumeMatch.missing} still missing from this folder</span>
            )}
          </p>
          {!resumeMatch && check.problems.length > 0 && (
            <div className="ux-notice" style={{ marginTop: 12 }}>
              These will be left out:
              <ul style={{ margin: "6px 0 0 18px" }}>
                {check.problems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}
                {check.problems.length > 6 && <li>and {check.problems.length - 6} more</li>}
              </ul>
            </div>
          )}
          <div className="ux-formgrid" style={{ marginTop: 16 }}>
            {add && (
              <label className="ux-field ux-full">
                <span>Upload into</span>
                <select
                  className="ux-input"
                  value={albumId === null ? "" : albumId}
                  onChange={(e) => setAlbumId(e.target.value === "" ? null : e.target.value)}
                  data-field="upload-album"
                >
                  {add.albums.filter((a) => a.section === "photos").length > 0 && (
                    <optgroup label="Photos">
                      {add.albums.filter((a) => a.section === "photos").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </optgroup>
                  )}
                  {add.albums.filter((a) => a.section === "films").length > 0 && (
                    <optgroup label="Films">
                      {add.albums.filter((a) => a.section === "films").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </optgroup>
                  )}
                  <option value="auto">Albums named after the folders</option>
                  <option value="">No album</option>
                </select>
              </label>
            )}
            {!resumeId && !add && (
              <label className="ux-field ux-full">
                <span>Title the client will see</span>
                <input className="ux-input" value={title} maxLength={180} onChange={(e) => setTitle(e.target.value)} placeholder="Wedding photos, edited" />
              </label>
            )}
            {!add?.published && (
              <label className="ux-tl-check ux-full">
                <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
                Publish to the client when the upload finishes (available for 30 days)
              </label>
            )}
          </div>
        </div>
      )}

      {(phase === "uploading" || phase === "finishing" || phase === "done") && (
        <div style={{ marginTop: 20 }}>
          <div className="ux-dprogress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ width: `${phase === "done" ? 100 : pct}%` }} />
          </div>
          <p style={{ marginTop: 10 }}>
            {phase === "done"
              ? "All files uploaded."
              : phase === "finishing"
                ? "Finishing…"
                : `${pct}% · ${formatBytes(uploaded)} of ${formatBytes(totalBytes)} · ${doneCount} of ${startedRef.current.length || fileCount} files`}
          </p>
          {phase === "uploading" && retries > 0 && uploaded > 0 && (
            <p className="ux-muted">The connection dropped {retries} time(s); the upload is retrying on its own.</p>
          )}
          {phase === "uploading" && retries >= 6 && uploaded === 0 && (
            <div className="ux-notice ux-notice--error" style={{ marginTop: 8 }}>
              Nothing has uploaded yet. Either this computer is offline, or the storage is refusing uploads from this
              address (check the bucket&apos;s CORS policy allows PUT from this portal). Pause and try again once fixed.
            </div>
          )}
          {phase === "uploading" && (
            <p className="ux-muted">Keep this window open. Closing it pauses the upload; you can continue later.</p>
          )}
        </div>
      )}

      {failedCount > 0 && phase === "review" && (
        <ul className="ux-muted" style={{ marginTop: 12, maxHeight: 140, overflow: "auto" }}>
          {startedRef.current
            .filter((i) => states[i.started.id]?.state === "failed")
            .slice(0, 20)
            .map((i) => (
              <li key={i.started.id}>{i.started.relativePath}: {states[i.started.id]?.error}</li>
            ))}
        </ul>
      )}

      {emptyTitle === null && (
      <div className="ux-dialog-actions">
        <button type="button" className="ux-btn ux-btn--secondary" onClick={close}>
          {phase === "done" ? "Close" : phase === "uploading" ? "Pause" : "Cancel"}
        </button>
        {phase === "review" && failedCount > 0 && deliveryId && (resumeId || !add || batchStarted) && (
          <button type="button" className="ux-btn ux-btn--primary" onClick={retryFailed}>Retry failed files</button>
        )}
        {phase === "review" && failedCount === 0 && (
          <button
            type="button"
            className="ux-btn ux-btn--primary"
            onClick={start}
            disabled={fileCount === 0 || (!resumeId && !add && !title.trim())}
            data-action="start-upload"
          >
            Upload {fileCount.toLocaleString()} file(s)
          </button>
        )}
      </div>
      )}
    </Dialog>
  );
}
