"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  completeDeliveryFile,
  deleteDelivery,
  extendDelivery,
  finishDelivery,
  getDeliveryFileLink,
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
import type { Delivery, DeliveryFileView } from "@/lib/types";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { EmptyState, Section, StatusMark, type Tone } from "@/components/ux/primitives";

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
            New delivery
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
          Drag in a whole folder of finished photos or videos. The client downloads them from this page.
        </EmptyState>
      ) : (
        visible.map((d) => (
          <DeliveryBlock
            key={d.id}
            projectId={projectId}
            delivery={d}
            isStaff={isStaff}
            canManage={canManage}
            isAdmin={isAdmin}
            onResume={() => setUploadFor({ resumeId: d.id })}
          />
        ))
      )}
      {uploadFor && (
        <UploadDialog projectId={projectId} resumeId={uploadFor.resumeId} onClose={() => setUploadFor(null)} />
      )}
    </Section>
  );
}

// ── One delivery ────────────────────────────────────────────────────────────

function DeliveryBlock({
  projectId,
  delivery: d,
  isStaff,
  canManage,
  isAdmin,
  onResume,
}: {
  projectId: string;
  delivery: Delivery;
  isStaff: boolean;
  canManage: boolean;
  isAdmin: boolean;
  onResume: () => void;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [busy, setBusy] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);
  const [zipParts, setZipParts] = useState<string[] | null>(null);

  const ready = d.files.filter((f) => f.status === "ready");
  const images = ready.filter((f) => f.thumb_url);
  const others = ready.filter((f) => !f.thumb_url);
  const shownImages = showAll ? images : images.slice(0, 24);
  const status = statusOf(d);

  async function run(key: string, fn: () => Promise<{ error?: string }>, ok: string) {
    setBusy(key);
    const res = await fn();
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast(ok);
      router.refresh();
    }
  }

  async function togglePublish() {
    const publish = !d.is_visible_to_client;
    const yes = await askConfirm({
      title: publish ? "Publish this delivery?" : "Hide this delivery from the client?",
      body: publish
        ? `The client can download ${d.file_count} file(s) for 30 days${d.expires_at && new Date(d.expires_at) > new Date() ? ` (until ${fmtDate(d.expires_at)})` : ""}. After that the files are removed from storage.`
        : "The client will no longer see these files. Links already opened stop working within 10 minutes.",
      confirmLabel: publish ? "Publish" : "Hide from client",
      destructive: !publish,
    });
    if (yes) await run("publish", () => setDeliveryVisibility(projectId, d.id, publish), publish ? "Delivery published" : "Delivery hidden");
  }

  async function remove() {
    const yes = await askConfirm({
      title: "Delete this delivery?",
      body: `${d.file_count || d.files.length} file(s) (${formatBytes(d.total_bytes || d.files.reduce((a, f) => a + f.size_bytes, 0))}) will be removed from storage. This cannot be undone.`,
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

  async function downloadOne(f: DeliveryFileView) {
    setBusy(f.id);
    const res = await getDeliveryFileLink(f.id);
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else if (res.url) window.location.assign(res.url);
  }

  return (
    <article className="ux-delivery" aria-labelledby={`dl-${d.id}`}>
      <div className="ux-delivery-head">
        <div>
          <h3 id={`dl-${d.id}`}>{d.title}</h3>
          <p className="ux-muted">
            {(d.status === "ready" ? d.file_count : d.files.length).toLocaleString()} files ·{" "}
            {formatBytes(d.status === "ready" ? d.total_bytes : d.files.reduce((a, f) => a + f.size_bytes, 0))}
            {!isStaff && d.expires_at && <> · Available until {fmtDate(d.expires_at)}</>}
          </p>
          {isStaff && (
            <p style={{ marginTop: 4 }}>
              <StatusMark tone={status.tone}>{status.label}</StatusMark>
              {d.status === "uploading" && (
                <span className="ux-muted"> · {ready.length} of {d.files.length} uploaded</span>
              )}
            </p>
          )}
        </div>
        <div className="ux-rowactions">
          {d.status === "ready" && (
            <button type="button" className="ux-btn ux-btn--primary" onClick={downloadAll} disabled={busy === "zip"} data-action="download-all">
              {busy === "zip" ? "Preparing…" : "Download all"}
            </button>
          )}
          {isStaff && canManage && d.status === "uploading" && (
            <button type="button" className="ux-textbtn" onClick={onResume}>Continue upload</button>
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
                <button
                  type="button"
                  className="ux-textbtn"
                  disabled={busy !== null}
                  onClick={() => run("extend", () => extendDelivery(projectId, d.id, 30), "Extended by 30 days")}
                >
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

      {d.status !== "expired" && images.length > 0 && (
        <>
          <ul className="ux-dgrid" aria-label="Photos">
            {shownImages.map((f, i) => (
              <li key={f.id}>
                <button type="button" onClick={() => setViewer(i)} title={f.relative_path}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={f.thumb_url!} alt={f.relative_path.split("/").pop()} loading="lazy" decoding="async" />
                </button>
              </li>
            ))}
          </ul>
          {images.length > shownImages.length && (
            <button type="button" className="ux-textbtn" style={{ marginTop: 12 }} onClick={() => setShowAll(true)}>
              Show all {images.length} photos
            </button>
          )}
        </>
      )}

      {d.status !== "expired" && others.length > 0 && (
        <div className="ux-tablewrap" style={{ marginTop: 16 }}>
          <table className="ux-table ux-table--stack">
            <thead>
              <tr>
                <th>File</th>
                <th>Size</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {others.slice(0, showAll ? undefined : 50).map((f) => (
                <tr key={f.id}>
                  <td><span className="ux-cell-main">{f.relative_path}</span></td>
                  <td data-label="Size" className="ux-muted">{formatBytes(f.size_bytes)}</td>
                  <td>
                    <button type="button" className="ux-textbtn" onClick={() => downloadOne(f)} disabled={busy === f.id}>
                      {busy === f.id ? "Preparing…" : "Download"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!showAll && others.length > 50 && (
            <button type="button" className="ux-textbtn" style={{ marginTop: 12 }} onClick={() => setShowAll(true)}>
              Show all {others.length} files
            </button>
          )}
        </div>
      )}

      {zipParts && (
        <Dialog onClose={() => setZipParts(null)} labelledBy={`zp-${d.id}`}>
          <h3 id={`zp-${d.id}`}>Download all, in {zipParts.length} parts</h3>
          <p className="ux-muted" style={{ marginTop: 8 }}>
            This delivery is large, so it comes as {zipParts.length} zip files. Download each one; together they hold every file.
          </p>
          <ul style={{ marginTop: 16, display: "grid", gap: 10 }}>
            {zipParts.map((u, i) => (
              <li key={u}>
                <a className="ux-btn ux-btn--secondary" href={u}>Part {i + 1} of {zipParts.length}</a>
              </li>
            ))}
          </ul>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setZipParts(null)}>Close</button>
          </div>
        </Dialog>
      )}

      {viewer !== null && (
        <Viewer files={images} index={viewer} onIndex={setViewer} onClose={() => setViewer(null)} onDownload={downloadOne} />
      )}
    </article>
  );
}

// ── Full-size photo viewer ──────────────────────────────────────────────────

function Viewer({
  files,
  index,
  onIndex,
  onClose,
  onDownload,
}: {
  files: DeliveryFileView[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onDownload: (f: DeliveryFileView) => void;
}) {
  const f = files[index];
  const [full, setFull] = useState<{ id: string; url: string } | null>(null);

  useEffect(() => {
    let live = true;
    getDeliveryFileLink(f.id, { inline: true }).then((r) => {
      if (live && r.url) setFull({ id: f.id, url: r.url });
    });
    return () => {
      live = false;
    };
  }, [f.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" && index < files.length - 1) onIndex(index + 1);
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, files.length, onIndex]);

  const src = full?.id === f.id ? full.url : f.thumb_url!;
  return (
    <Dialog onClose={onClose} labelledBy="viewer-title" maxWidth={1200}>
      <div className="ux-viewer">
        <div className="ux-viewer-bar">
          <h3 id="viewer-title">{f.relative_path.split("/").pop()}</h3>
          <span className="ux-muted">{index + 1} of {files.length}</span>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={f.relative_path} />
        <div className="ux-dialog-actions">
          <button type="button" className="ux-btn ux-btn--secondary" disabled={index === 0} onClick={() => onIndex(index - 1)}>Previous</button>
          <button type="button" className="ux-btn ux-btn--secondary" disabled={index === files.length - 1} onClick={() => onIndex(index + 1)}>Next</button>
          <button type="button" className="ux-btn ux-btn--primary" onClick={() => onDownload(f)}>Download</button>
          <button type="button" className="ux-btn ux-btn--secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </Dialog>
  );
}

// ── Upload dialog ───────────────────────────────────────────────────────────

type Phase = "pick" | "review" | "uploading" | "finishing" | "done";

function UploadDialog({ projectId, resumeId, onClose }: { projectId: string; resumeId?: string; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [phase, setPhase] = useState<Phase>("pick");
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [title, setTitle] = useState("");
  const [publish, setPublish] = useState(true);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [resume, setResume] = useState<{ title: string; files: StartedFile[] } | null>(null);
  const [deliveryId, setDeliveryId] = useState<string | null>(resumeId ?? null);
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

  // For a resumed delivery: match the re-selected folder against what is still missing.
  const resumeMatch = useMemo(() => {
    if (!resume) return null;
    const byPath = new Map(picked.map((p) => [p.relativePath.toLowerCase(), p.file]));
    const items: { started: StartedFile; file: File }[] = [];
    let missing = 0;
    for (const s of resume.files) {
      const f = byPath.get(s.relativePath.toLowerCase());
      if (f && f.size === s.size) items.push({ started: s, file: f });
      else missing++;
    }
    return { items, missing };
  }, [resume, picked]);

  const accept = useCallback((files: PickedFile[]) => {
    setError("");
    setPicked(files);
    if (!resumeId) setTitle((t) => t || topFolderName(files));
    setPhase("review");
  }, [resumeId]);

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
        complete: (fileId, thumbnail, crc32) => completeDeliveryFile(id, fileId, { thumbnail, crc32 }),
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
    const fin = await finishDelivery(id, { publish });
    if (fin.error) {
      setPhase("review");
      setError(fin.error);
      return;
    }
    setPhase("done");
    toast(fin.published ? "Delivery uploaded and published" : "Delivery uploaded");
    router.refresh();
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
    if (deliveryId) {
      // Already created in this dialog (for example, finishing failed): send
      // whatever is not done yet, then finish. Never create a second delivery.
      await runUpload(startedRef.current.filter((i) => states[i.started.id]?.state !== "done"), deliveryId);
      return;
    }
    if (check.files.length === 0) {
      setError(check.problems[0] ?? "Choose a folder first");
      return;
    }
    const byPath = new Map(picked.map((p) => [p.relativePath, p.file]));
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
  const pct = totalBytes > 0 ? Math.min(100, Math.floor((uploaded / totalBytes) * 100)) : 0;

  return (
    <Dialog onClose={close} labelledBy="up-title" maxWidth={680} dismissible={phase === "pick" || phase === "review" || phase === "done"}>
      <h3 id="up-title">{resumeId ? `Continue upload${resume ? `: ${resume.title}` : ""}` : "New delivery"}</h3>
      {error && <div className="ux-notice ux-notice--error" style={{ marginTop: 16 }}>{error}</div>}

      {(phase === "pick" || phase === "review") && (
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
              : "Photos, videos, audio and PDFs. Subfolders are kept. Up to 3,000 files."}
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
            {!resumeId && (
              <label className="ux-field ux-full">
                <span>Title the client will see</span>
                <input className="ux-input" value={title} maxLength={180} onChange={(e) => setTitle(e.target.value)} placeholder="Wedding photos, edited" />
              </label>
            )}
            <label className="ux-tl-check ux-full">
              <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
              Publish to the client when the upload finishes (available for 30 days)
            </label>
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
          {phase === "uploading" && retries > 0 && (
            <p className="ux-muted">The connection dropped {retries} time(s); the upload is retrying on its own.</p>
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

      <div className="ux-dialog-actions">
        <button type="button" className="ux-btn ux-btn--secondary" onClick={close}>
          {phase === "done" ? "Close" : phase === "uploading" ? "Pause" : "Cancel"}
        </button>
        {phase === "review" && failedCount > 0 && deliveryId && (
          <button type="button" className="ux-btn ux-btn--primary" onClick={retryFailed}>Retry failed files</button>
        )}
        {phase === "review" && failedCount === 0 && (
          <button
            type="button"
            className="ux-btn ux-btn--primary"
            onClick={start}
            disabled={fileCount === 0 || (!resumeId && !title.trim())}
            data-action="start-upload"
          >
            Upload {fileCount.toLocaleString()} file(s)
          </button>
        )}
      </div>
    </Dialog>
  );
}
