"use client";

// Client gallery for a delivery: cover, sets, justified grid, full-screen
// viewer with slideshow and swipe, favourites, sharing, and the payment lock.
// The server decides what each viewer gets (clean or watermarked previews,
// whether originals can be downloaded); this component only presents it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  getDeliveryFileLink,
  getDeliveryZipLink,
  getShareLink,
  resetShareLink,
  setDeliveryCover,
  setDeliveryDownloads,
  setFavourite,
} from "@/lib/actions/deliveries";
import { commonFolder, justifiedRows, setOf } from "@/lib/delivery/gallery";
import { formatBytes } from "@/lib/delivery/rules";
import type { Delivery, DeliveryFileView } from "@/lib/types";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { money } from "@/components/ux/primitives";

type Mode = "client" | "staff" | "guest";

const fmtDate = (d: string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const fileName = (p: string) => p.split("/").pop() ?? p;
const ratioOf = (f: DeliveryFileView) => (f.width && f.height ? f.width / f.height : 1.5);

export default function DeliveryGallery({
  delivery: d,
  mode,
  eventDate,
  payHref,
  heading,
}: {
  delivery: Delivery;
  mode: Mode;
  eventDate?: string | null;
  payHref?: string | null;
  heading?: string;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [files, setFiles] = useState(d.files);
  useEffect(() => setFiles(d.files), [d.files]);

  const media = useMemo(() => files.filter((f) => (f.kind === "image" || f.kind === "video") && f.thumb_url), [files]);
  const others = useMemo(() => files.filter((f) => !media.includes(f)), [files, media]);
  const common = useMemo(() => commonFolder(media.map((f) => f.relative_path)), [media]);
  const sets = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of media) m.set(setOf(f.relative_path, common), (m.get(setOf(f.relative_path, common)) ?? 0) + 1);
    return m.size > 1 ? [...m.entries()] : [];
  }, [media, common]);

  const [tab, setTab] = useState<string>("all");
  const shown = useMemo(() => {
    if (tab === "favourites") return media.filter((f) => f.favourite);
    if (tab === "all") return media;
    return media.filter((f) => setOf(f.relative_path, common) === tab);
  }, [media, tab, common]);
  const favCount = media.filter((f) => f.favourite).length;

  const [viewer, setViewer] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<string | null>(null);
  const [zipParts, setZipParts] = useState<string[] | null>(null);

  const lock = d.lock;
  const canDownload = mode !== "guest" && lock.canDownload;
  const locked = mode === "client" && !lock.canDownload;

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
    if (res.error || !res.url) toast(res.error ?? "Could not prepare the download", "error");
    else window.location.assign(res.url);
  }

  async function toggleFavourite(f: DeliveryFileView) {
    const on = !f.favourite;
    setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, favourite: on } : x)));
    const res = await setFavourite(d.id, f.id, on);
    if (res.error) {
      setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, favourite: !on } : x)));
      toast(res.error, "error");
    }
  }

  async function openShare(reset = false) {
    setBusy("share");
    const res = reset ? await resetShareLink(d.id) : await getShareLink(d.id);
    setBusy(null);
    if (res.error || !res.url) toast(res.error ?? "Could not create a link", "error");
    else setShare(res.url);
  }

  async function toggleUnlock() {
    const unlock = !d.downloads_unlocked;
    const ok = await askConfirm({
      title: unlock ? "Allow downloads now?" : "Lock downloads again?",
      body: unlock
        ? "The client can download originals and the watermark is removed, even though the project's invoices are not cleared."
        : "Downloads close again until the project's invoices are paid in full.",
      confirmLabel: unlock ? "Allow downloads" : "Lock downloads",
      destructive: !unlock,
    });
    if (!ok) return;
    setBusy("unlock");
    const res = await setDeliveryDownloads(d.project_id, d.id, unlock);
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast(unlock ? "Downloads allowed" : "Downloads locked");
      router.refresh();
    }
  }

  async function copyFavouriteNames() {
    const names = files.filter((f) => (f.fav_count ?? 0) > 0).map((f) => fileName(f.relative_path).replace(/\.[^.]+$/, ""));
    try {
      await navigator.clipboard.writeText(names.join(", "));
      toast(`${names.length} file names copied`);
    } catch {
      toast("Could not copy", "error");
    }
  }

  const date = eventDate ? fmtDate(eventDate) : d.ready_at ? fmtDate(d.ready_at) : null;
  const staffFavs = mode === "staff" ? files.filter((f) => (f.fav_count ?? 0) > 0).length : 0;

  return (
    <div className="ux-gal" onContextMenu={mode !== "staff" && !canDownload ? (e) => e.preventDefault() : undefined}>
      {d.cover_url && (
        <div className="ux-gal-cover">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={d.cover_url} alt="" />
        </div>
      )}

      <header className="ux-gal-head">
        <div>
          {heading && <p className="ux-gal-kicker">{heading}</p>}
          <h1>{d.title}</h1>
          <p className="ux-muted">
            {date && <>{date} · </>}
            {media.length.toLocaleString()} {media.length === 1 ? "item" : "items"}
            {mode !== "guest" && d.expires_at && <> · Available until {fmtDate(d.expires_at)}</>}
          </p>
        </div>
        <div className="ux-gal-actions">
          {canDownload && (
            <button type="button" className="ux-btn ux-btn--primary" onClick={downloadAll} disabled={busy === "zip"} data-action="download-all">
              {busy === "zip" ? "Preparing…" : `Download all (${formatBytes(d.total_bytes)})`}
            </button>
          )}
          {locked && payHref && (
            <a className="ux-btn ux-btn--primary" href={payHref} data-action="pay-to-download">
              Pay {money(lock.balance, lock.currency)} to download
            </a>
          )}
          {mode !== "guest" && d.is_visible_to_client && d.status === "ready" && (
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => openShare(false)} disabled={busy === "share"} data-action="share">
              Share
            </button>
          )}
          {mode === "staff" && (
            <button type="button" className="ux-btn ux-btn--secondary" onClick={toggleUnlock} disabled={busy === "unlock"} data-action="toggle-unlock">
              {d.downloads_unlocked ? "Lock downloads" : "Allow downloads now"}
            </button>
          )}
        </div>
      </header>

      {locked && (
        <div className="ux-gal-note" role="note">
          {lock.issued
            ? <>These are watermarked previews. Downloads of the full-resolution files open once the balance of <b>{money(lock.balance, lock.currency)}</b> on this project is paid.</>
            : <>These are watermarked previews. Downloads open once this project&apos;s invoice is paid.</>}
        </div>
      )}
      {mode === "staff" && (
        <div className="ux-gal-note" role="note">
          Client view:{" "}
          {lock.cleared
            ? <>invoices cleared, so the client sees clean previews and can download.</>
            : d.downloads_unlocked
              ? <>downloads allowed early by staff (no watermark).</>
              : lock.issued
                ? <>locked, {money(lock.balance, lock.currency)} still owed. Previews are watermarked.</>
                : <>locked, no invoice issued on this project yet. Previews are watermarked.</>}
          {staffFavs > 0 && (
            <>
              {" "}· Client favourites: <b>{staffFavs}</b>{" "}
              <button type="button" className="ux-textbtn" onClick={copyFavouriteNames}>Copy file names</button>
            </>
          )}
        </div>
      )}
      {mode === "guest" && (
        <div className="ux-gal-note" role="note">Shared with you to view. Photos in this gallery cannot be downloaded.</div>
      )}

      {(sets.length > 0 || mode === "client") && (
        <nav className="ux-gal-tabs" aria-label="Sets">
          <button type="button" className={tab === "all" ? "is-on" : ""} onClick={() => setTab("all")}>All</button>
          {sets.map(([name, n]) => (
            <button type="button" key={name} className={tab === name ? "is-on" : ""} onClick={() => setTab(name)}>
              {name} <span>{n}</span>
            </button>
          ))}
          {mode === "client" && (
            <button type="button" className={tab === "favourites" ? "is-on" : ""} onClick={() => setTab("favourites")}>
              ♥ Favourites <span>{favCount}</span>
            </button>
          )}
        </nav>
      )}

      {shown.length === 0 ? (
        <p className="ux-muted" style={{ padding: "32px 0" }}>
          {tab === "favourites" ? "Tap the heart on a photo to add it to your favourites." : "Nothing here yet."}
        </p>
      ) : (
        <JustifiedGrid files={shown} onOpen={(i) => setViewer(i)} onFavourite={mode === "client" ? toggleFavourite : undefined} staff={mode === "staff"} />
      )}

      {mode !== "guest" && others.length > 0 && (
        <div className="ux-tablewrap" style={{ marginTop: 32 }}>
          <table className="ux-table ux-table--stack">
            <thead>
              <tr><th>Other files</th><th>Size</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {others.map((f) => (
                <tr key={f.id}>
                  <td><span className="ux-cell-main">{fileName(f.relative_path)}</span></td>
                  <td data-label="Size" className="ux-muted">{formatBytes(f.size_bytes)}</td>
                  <td>
                    {canDownload ? (
                      <button type="button" className="ux-textbtn" onClick={() => downloadOne(f)} disabled={busy === f.id}>
                        {busy === f.id ? "Preparing…" : "Download"}
                      </button>
                    ) : (
                      <span className="ux-muted">After payment</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {viewer !== null && shown[viewer] && (
        <Lightbox
          files={shown}
          index={viewer}
          onIndex={setViewer}
          onClose={() => setViewer(null)}
          mode={mode}
          canDownload={canDownload}
          onDownload={downloadOne}
          onFavourite={mode === "client" ? toggleFavourite : undefined}
          onCover={
            mode === "staff"
              ? async (f) => {
                  const res = await setDeliveryCover(d.project_id, d.id, f.id);
                  if (res.error) toast(res.error, "error");
                  else {
                    toast("Cover photo set");
                    router.refresh();
                  }
                }
              : undefined
          }
        />
      )}

      {share && (
        <Dialog onClose={() => setShare(null)} labelledBy="share-title">
          <h3 id="share-title">Share this gallery</h3>
          <p className="ux-muted" style={{ marginTop: 8 }}>
            Anyone with this link can view the photos, without signing in. They cannot download them. The link stops
            working when the gallery expires{d.expires_at ? ` (${fmtDate(d.expires_at)})` : ""}.
          </p>
          <div className="ux-gal-share">
            <input className="ux-input" readOnly value={share.startsWith("http") ? share : `${location.origin}${share}`} onFocus={(e) => e.target.select()} />
            <button
              type="button"
              className="ux-btn ux-btn--primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(share.startsWith("http") ? share : `${location.origin}${share}`);
                  toast("Link copied");
                } catch {
                  toast("Select the link and copy it", "error");
                }
              }}
            >
              Copy link
            </button>
          </div>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-textbtn ux-textbtn--danger" onClick={() => openShare(true)} disabled={busy === "share"}>
              Stop this link and make a new one
            </button>
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setShare(null)}>Close</button>
          </div>
        </Dialog>
      )}

      {zipParts && (
        <Dialog onClose={() => setZipParts(null)} labelledBy="zp-title">
          <h3 id="zp-title">Download all, in {zipParts.length} parts</h3>
          <p className="ux-muted" style={{ marginTop: 8 }}>This gallery is large, so it comes as {zipParts.length} zip files. Download each one.</p>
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
    </div>
  );
}

// ── Justified grid ──────────────────────────────────────────────────────────

function JustifiedGrid({
  files,
  onOpen,
  onFavourite,
  staff,
}: {
  files: DeliveryFileView[];
  onOpen: (i: number) => void;
  onFavourite?: (f: DeliveryFileView) => void;
  staff: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = width > 0 && width < 600;
  const rows = useMemo(
    () => (width ? justifiedRows(files.map((f) => ({ id: f.id, ratio: ratioOf(f) })), width, narrow ? 150 : 260, narrow ? 3 : 6) : []),
    [files, width, narrow]
  );
  const index = useMemo(() => new Map(files.map((f, i) => [f.id, i])), [files]);

  return (
    <div ref={ref} className="ux-jgrid">
      {rows.map((row, r) => (
        <div key={r} className="ux-jrow" style={{ height: row.height, gap: narrow ? 3 : 6 }}>
          {row.items.map((it) => {
            const f = files[index.get(it.id)!];
            return (
              <div key={it.id} className="ux-jitem" style={{ width: it.width }}>
                <button type="button" className="ux-jopen" onClick={() => onOpen(index.get(it.id)!)} aria-label={`Open ${fileName(f.relative_path)}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={f.thumb_url!} alt="" loading="lazy" decoding="async" draggable={false} />
                  {f.kind === "video" && <span className="ux-jplay" aria-hidden="true">▶</span>}
                </button>
                {onFavourite && (
                  <button
                    type="button"
                    className={`ux-jheart${f.favourite ? " is-on" : ""}`}
                    aria-pressed={!!f.favourite}
                    aria-label={f.favourite ? "Remove from favourites" : "Add to favourites"}
                    onClick={() => onFavourite(f)}
                  >
                    ♥
                  </button>
                )}
                {staff && (f.fav_count ?? 0) > 0 && <span className="ux-jfav" title="Client favourite">♥</span>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ── Full-screen viewer ──────────────────────────────────────────────────────

function Lightbox({
  files,
  index,
  onIndex,
  onClose,
  mode,
  canDownload,
  onDownload,
  onFavourite,
  onCover,
}: {
  files: DeliveryFileView[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  mode: Mode;
  canDownload: boolean;
  onDownload: (f: DeliveryFileView) => void;
  onFavourite?: (f: DeliveryFileView) => void;
  onCover?: (f: DeliveryFileView) => void;
}) {
  const f = files[index];
  const [playing, setPlaying] = useState(false);
  const [video, setVideo] = useState<{ id: string; url: string } | null>(null);
  const touch = useRef<number | null>(null);
  const next = useCallback(() => onIndex(index < files.length - 1 ? index + 1 : 0), [index, files.length, onIndex]);
  const prev = useCallback(() => onIndex(index > 0 ? index - 1 : files.length - 1), [index, files.length, onIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === " " && f.kind === "image") {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [next, prev, f.kind]);

  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(next, 4000);
    return () => clearTimeout(t);
  }, [playing, index, next]);

  // Preload the neighbours so moving through feels instant.
  useEffect(() => {
    for (const n of [files[index + 1], files[index - 1]]) {
      if (n?.preview_url) {
        const img = new Image();
        img.src = n.preview_url;
      }
    }
  }, [index, files]);

  // Videos play from the original file, so only when downloads are open.
  useEffect(() => {
    if (f.kind !== "video" || !canDownload || mode === "guest") return;
    let live = true;
    getDeliveryFileLink(f.id, { inline: true }).then((r) => {
      if (live && r.url) setVideo({ id: f.id, url: r.url });
    });
    return () => {
      live = false;
    };
  }, [f.id, f.kind, canDownload, mode]);

  return (
    <Dialog onClose={onClose} labelledBy="lb-name" fullscreen>
    <div
      className="ux-lb"
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        touch.current = null;
        if (dx > 50) prev();
        else if (dx < -50) next();
      }}
    >
      <div className="ux-lb-bar">
        <span className="ux-lb-count">{index + 1} / {files.length}</span>
        <span className="ux-lb-name" id="lb-name">{fileName(f.relative_path)}</span>
        <span className="ux-lb-tools">
          {f.kind === "image" && (
            <button type="button" onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>{playing ? "Pause" : "Slideshow"}</button>
          )}
          {onFavourite && (
            <button type="button" className={f.favourite ? "is-on" : ""} aria-pressed={!!f.favourite} onClick={() => onFavourite(f)}>
              ♥ {f.favourite ? "Favourite" : "Add to favourites"}
            </button>
          )}
          {onCover && f.kind === "image" && <button type="button" onClick={() => onCover(f)}>Set as cover</button>}
          {canDownload && <button type="button" onClick={() => onDownload(f)}>Download</button>}
          <button type="button" onClick={onClose} aria-label="Close">✕</button>
        </span>
      </div>
      <div className="ux-lb-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <button type="button" className="ux-lb-nav ux-lb-prev" onClick={prev} aria-label="Previous">‹</button>
        {f.kind === "video" ? (
          video?.id === f.id ? (
            <video key={f.id} src={video.url} poster={f.thumb_url ?? undefined} controls autoPlay playsInline />
          ) : (
            <div className="ux-lb-video">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {f.thumb_url && <img src={f.thumb_url} alt="" draggable={false} />}
              <p>{mode === "guest" ? "Videos play in the client's own gallery." : canDownload ? "Loading video…" : "This video plays once the balance is paid."}</p>
            </div>
          )
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={f.id} src={f.preview_url ?? f.thumb_url ?? ""} alt={fileName(f.relative_path)} draggable={false} />
        )}
        <button type="button" className="ux-lb-nav ux-lb-next" onClick={next} aria-label="Next">›</button>
      </div>
    </div>
    </Dialog>
  );
}
