"use client";

// Client gallery for a delivery: cover, sets, justified grid, full-screen
// viewer with slideshow and swipe, favourites, sharing, and the payment lock.
// Albums are made by staff (subfolders become albums automatically). The server
// decides whether originals can be downloaded; this component only presents it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createAlbum,
  deleteAlbum,
  getDeliveryFileLink,
  getDeliveryZipLink,
  moveAlbum,
  moveFilesToAlbum,
  renameAlbum,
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
  const albums = d.albums ?? [];
  // Tabs: the staff's albums, or (for older deliveries without albums) the upload's subfolders.
  const tabs = useMemo(() => {
    if (albums.length) {
      const list: { key: string; label: string; match: (f: DeliveryFileView) => boolean }[] = albums.map((a) => ({
        key: `a:${a.id}`,
        label: a.name,
        match: (f: DeliveryFileView) => f.album_id === a.id,
      }));
      if (mode === "staff" && media.some((f) => !f.album_id)) list.push({ key: "none", label: "Not in an album", match: (f) => !f.album_id });
      return list.map((t) => ({ ...t, count: media.filter(t.match).length })).filter((t) => t.count > 0 || mode === "staff");
    }
    const m = new Map<string, number>();
    for (const f of media) m.set(setOf(f.relative_path, common), (m.get(setOf(f.relative_path, common)) ?? 0) + 1);
    if (m.size < 2) return [];
    return [...m.entries()].map(([name, count]) => ({ key: `s:${name}`, label: name, count, match: (f: DeliveryFileView) => setOf(f.relative_path, common) === name }));
  }, [albums, media, common, mode]);

  const [tab, setTab] = useState<string>("all");
  const shown = useMemo(() => {
    if (tab === "favourites") return media.filter((f) => f.favourite);
    const t = tabs.find((x) => x.key === tab);
    return t ? media.filter(t.match) : media;
  }, [media, tab, tabs]);
  const favCount = media.filter((f) => f.favourite).length;

  const [viewer, setViewer] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<string | null>(null);
  const [zipParts, setZipParts] = useState<string[] | null>(null);
  const [organising, setOrganising] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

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
        ? "The client can download the original files, even though the project's invoices are not cleared."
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
            <button
              type="button"
              className={`ux-btn ${organising ? "ux-btn--primary" : "ux-btn--secondary"}`}
              onClick={() => {
                setOrganising((o) => !o);
                setSelected(new Set());
              }}
              data-action="organise-albums"
            >
              {organising ? "Done organising" : "Organise albums"}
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
            ? <>You can view every photo now. Downloads of the full-resolution files open once the balance of <b>{money(lock.balance, lock.currency)}</b> on this project is paid.</>
            : <>You can view every photo now. Downloads open once this project&apos;s invoice is paid.</>}
        </div>
      )}
      {mode === "staff" && (
        <div className="ux-gal-note" role="note">
          Client view:{" "}
          {lock.cleared
            ? <>invoices cleared, so the client can download.</>
            : d.downloads_unlocked
              ? <>downloads allowed early by staff.</>
              : lock.issued
                ? <>downloads locked, {money(lock.balance, lock.currency)} still owed.</>
                : <>downloads locked, no invoice issued on this project yet.</>}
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

      {(tabs.length > 0 || mode === "client") && (
        <nav className="ux-gal-tabs" aria-label="Albums">
          <button type="button" className={tab === "all" ? "is-on" : ""} onClick={() => setTab("all")}>
            All <span>{media.length}</span>
          </button>
          {tabs.map((t) => (
            <button type="button" key={t.key} className={tab === t.key ? "is-on" : ""} onClick={() => setTab(t.key)}>
              {t.label} <span>{t.count}</span>
            </button>
          ))}
          {mode === "client" && (
            <button type="button" className={tab === "favourites" ? "is-on" : ""} onClick={() => setTab("favourites")}>
              ♥ Favourites <span>{favCount}</span>
            </button>
          )}
        </nav>
      )}

      {mode === "staff" && organising && (
        <AlbumOrganiser
          delivery={d}
          albums={albums}
          selected={selected}
          visible={shown}
          onSelect={setSelected}
          onDone={() => router.refresh()}
        />
      )}

      {shown.length === 0 ? (
        <p className="ux-muted" style={{ padding: "32px 0" }}>
          {tab === "favourites" ? "Tap the heart on a photo to add it to your favourites." : "Nothing here yet."}
        </p>
      ) : (
        <JustifiedGrid
          files={shown}
          onOpen={(i) => {
            if (!organising) return setViewer(i);
            const id = shown[i].id;
            setSelected((prev) => {
              const next = new Set(prev);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          selected={organising ? selected : undefined}
          onFavourite={mode === "client" ? toggleFavourite : undefined}
          staff={mode === "staff"}
        />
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
            Send this link to family and friends. They can view the photos without signing in, but cannot download
            them. The link stops working when the gallery expires{d.expires_at ? ` (${fmtDate(d.expires_at)})` : ""}.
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
          <ShareButtons url={share.startsWith("http") ? share : `${location.origin}${share}`} title={d.title} />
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
  selected,
}: {
  files: DeliveryFileView[];
  onOpen: (i: number) => void;
  onFavourite?: (f: DeliveryFileView) => void;
  staff: boolean;
  selected?: Set<string>;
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
              <div key={it.id} className={`ux-jitem${selected?.has(f.id) ? " is-selected" : ""}`} style={{ width: it.width }}>
                <button
                  type="button"
                  className={`ux-jopen${selected ? " is-picking" : ""}`}
                  onClick={() => onOpen(index.get(it.id)!)}
                  aria-label={selected ? `Select ${fileName(f.relative_path)}` : `Open ${fileName(f.relative_path)}`}
                  aria-pressed={selected ? selected.has(f.id) : undefined}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={f.thumb_url!} alt="" loading="lazy" decoding="async" draggable={false} />
                  {f.kind === "video" && <span className="ux-jplay" aria-hidden="true">▶</span>}
                  {selected && <span className="ux-jcheck" aria-hidden="true">{selected.has(f.id) ? "✓" : ""}</span>}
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

// ── Sharing: WhatsApp, email, or the phone's own share sheet ───────────────

function ShareButtons({ url, title }: { url: string; title: string }) {
  const text = `Photos from ${title}: ${url}`;
  const [canNative, setCanNative] = useState(false);
  useEffect(() => setCanNative(typeof navigator !== "undefined" && typeof navigator.share === "function"), []);
  return (
    <div className="ux-gal-sharevia">
      <a className="ux-btn ux-btn--secondary" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" data-action="share-whatsapp">
        WhatsApp
      </a>
      <a
        className="ux-btn ux-btn--secondary"
        href={`mailto:?subject=${encodeURIComponent(`Photos: ${title}`)}&body=${encodeURIComponent(`Here are the photos from ${title}:\n\n${url}\n\nYou can view them in your browser; no sign-in needed.`)}`}
        data-action="share-email"
      >
        Email
      </a>
      {canNative && (
        <button type="button" className="ux-btn ux-btn--secondary" onClick={() => navigator.share({ title, text: `Photos from ${title}`, url }).catch(() => undefined)}>
          More…
        </button>
      )}
    </div>
  );
}

// ── Staff: organise albums ──────────────────────────────────────────────────

function AlbumOrganiser({
  delivery: d,
  albums,
  selected,
  visible,
  onSelect,
  onDone,
}: {
  delivery: Delivery;
  albums: { id: string; name: string }[];
  selected: Set<string>;
  visible: DeliveryFileView[];
  onSelect: (s: Set<string>) => void;
  onDone: () => void;
}) {
  const { toast, confirm: askConfirm } = useFeedback();
  const [name, setName] = useState("");
  const [target, setTarget] = useState<string>(albums[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!albums.some((a) => a.id === target)) setTarget(albums[0]?.id ?? "");
  }, [albums, target]);

  async function run(fn: () => Promise<{ error?: string }>, ok?: string) {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.error) {
      toast(res.error, "error");
      return false;
    }
    if (ok) toast(ok);
    onDone();
    return true;
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    const res = await createAlbum(d.id, n);
    if (res.error) return toast(res.error, "error");
    setName("");
    if (res.id) setTarget(res.id);
    // New album with photos already picked: put them straight in.
    if (res.id && selected.size) {
      await moveFilesToAlbum(d.id, [...selected], res.id);
      onSelect(new Set());
    }
    toast(`Album "${n}" created`);
    onDone();
  }

  async function move() {
    if (!selected.size) return toast("Click photos to select them first", "error");
    const album = albums.find((a) => a.id === target);
    const ok = await run(() => moveFilesToAlbum(d.id, [...selected], target || null), album ? `Moved to ${album.name}` : "Removed from album");
    if (ok) onSelect(new Set());
  }

  return (
    <section className="ux-org" aria-label="Organise albums">
      <form className="ux-org-row" onSubmit={add}>
        <input className="ux-input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="New album, e.g. Ceremony" aria-label="New album name" />
        <button type="submit" className="ux-btn ux-btn--secondary" disabled={!name.trim()}>Create album</button>
      </form>

      {albums.length > 0 && (
        <ul className="ux-org-albums">
          {albums.map((a, i) => (
            <li key={a.id}>
              <span>{a.name}</span>
              <button type="button" className="ux-textbtn" disabled={busy || i === 0} onClick={() => run(() => moveAlbum(d.id, a.id, -1))} aria-label={`Move ${a.name} earlier`}>↑</button>
              <button type="button" className="ux-textbtn" disabled={busy || i === albums.length - 1} onClick={() => run(() => moveAlbum(d.id, a.id, 1))} aria-label={`Move ${a.name} later`}>↓</button>
              <button type="button" className="ux-textbtn" onClick={() => setRenaming({ id: a.id, name: a.name })}>Rename</button>
              <button
                type="button"
                className="ux-textbtn ux-textbtn--danger"
                onClick={async () => {
                  const yes = await askConfirm({ title: `Delete the album "${a.name}"?`, body: "The photos stay in the gallery; only the album goes.", confirmLabel: "Delete album", destructive: true });
                  if (yes) await run(() => deleteAlbum(d.id, a.id), "Album deleted");
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="ux-org-row ux-org-move">
        <span>
          <b>{selected.size}</b> selected{" "}
          <button type="button" className="ux-textbtn" onClick={() => onSelect(new Set(visible.map((f) => f.id)))}>Select all shown</button>{" "}
          {selected.size > 0 && <button type="button" className="ux-textbtn" onClick={() => onSelect(new Set())}>Clear</button>}
        </span>
        <span className="ux-org-to">
          <select className="ux-input" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Album to move to">
            {albums.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            <option value="">No album</option>
          </select>
          <button type="button" className="ux-btn ux-btn--primary" onClick={move} disabled={busy || selected.size === 0}>Move selected</button>
        </span>
      </div>
      <p className="ux-muted" style={{ fontSize: 13 }}>Click photos to select them, then move them into an album. Clients see each album as a tab.</p>

      {renaming && (
        <Dialog onClose={() => setRenaming(null)} labelledBy="rn-title">
          <h3 id="rn-title">Rename album</h3>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run(() => renameAlbum(d.id, renaming.id, renaming.name), "Album renamed")) setRenaming(null);
            }}
          >
            <input className="ux-input" style={{ marginTop: 16, width: "100%" }} value={renaming.name} maxLength={80} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} aria-label="Album name" />
            <div className="ux-dialog-actions">
              <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setRenaming(null)}>Cancel</button>
              <button type="submit" className="ux-btn ux-btn--primary" disabled={busy || !renaming.name.trim()}>Save</button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
