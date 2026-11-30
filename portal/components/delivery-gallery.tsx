"use client";

// A delivery's gallery: cover, then two parts. Photos: album tabs and a
// justified grid with a full-screen viewer (slideshow, swipe, favourites).
// Films: Highlights, Feature film, Full video and so on, each played in the
// viewer. Staff create albums (Photos or Films) and upload straight into them.
// The server decides whether originals can be downloaded; this component only
// presents it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addAlbums,
  addPhotoComment,
  createAlbum,
  deletePhotoComment,
  getGuestFileLink,
  getShareDetails,
  resolvePhotoComment,
  setCoverStyle,
  setGuestDownloads,
  setShareOptions,
  type ShareInfo,
  deleteDeliveryFiles,
  listAlbumSources,
  setFileOrder,
  setFilesHidden,
  deleteAlbum,
  getDeliveryFileLink,
  getDeliveryZipLink,
  moveAlbum,
  moveFilesToAlbum,
  renameAlbum,
  getShareLink,
  extendDelivery,
  galleryWhatsAppLink,
  notifyDeliveryClient,
  renameDelivery,
  reopenDeliverySelection,
  requestMoreTime,
  resetShareLink,
  setDeliverySelection,
  submitDeliverySelection,
  setAlbumCover,
  setDeliveryCover,
  setDeliveryDownloads,
  setFavourite,
  type AlbumSection,
} from "@/lib/actions/deliveries";
import { linkInvoiceToProject } from "@/lib/actions/invoices";
import { commonFolder, justifiedRows, setOf } from "@/lib/delivery/gallery";
import { formatBytes } from "@/lib/delivery/rules";
import type { Delivery, DeliveryAlbum, DeliveryComment, DeliveryFileView } from "@/lib/types";
import { Dialog } from "@/components/ux/dialog";
import { useFeedback } from "@/components/ux/feedback";
import { money } from "@/components/ux/primitives";
import { UploadDialog, type AddTarget } from "@/components/deliveries-section";
import { PayToDownload, PaymentReturn } from "@/components/pay-to-download";
import { SCH_BRAND } from "@/lib/pdf/invoice-doc";

type Mode = "client" | "staff" | "guest";

const fmtDate = (d: string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const fileName = (p: string) => p.split("/").pop() ?? p;
const ratioOf = (f: DeliveryFileView) => (f.width && f.height ? f.width / f.height : 1.5);
const filmTitle = (p: string) => fileName(p).replace(/\.[^.]+$/, "").replace(/[_]+/g, " ");
const sumBytes = (list: DeliveryFileView[]) => list.reduce((a, f) => a + f.size_bytes, 0);
const fmtShort = (d: string | null) => {
  if (!d) return "";
  const t = new Date(d);
  const today = new Date();
  if (t.toDateString() === today.toDateString()) return "today";
  return t.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

export default function DeliveryGallery({
  delivery: d,
  mode,
  eventDate,
  payHref,
  heading,
  shareToken,
}: {
  delivery: Delivery;
  mode: Mode;
  eventDate?: string | null;
  payHref?: string | null;
  heading?: string;
  /** guest page: the share link's token (for web-size downloads when allowed) */
  shareToken?: string;
}) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [files, setFiles] = useState(d.files);
  useEffect(() => setFiles(d.files), [d.files]);
  const [comments, setComments] = useState<DeliveryComment[]>(d.comments ?? []);
  useEffect(() => setComments(d.comments ?? []), [d.comments]);
  const openComments = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of comments) if (!c.resolved_at) m.set(c.file_id, (m.get(c.file_id) ?? 0) + 1);
    return m;
  }, [comments]);
  const openCommentCount = [...openComments.values()].reduce((a, n) => a + n, 0);


  const albums = useMemo(() => d.albums ?? [], [d.albums]);
  const photoAlbums = albums.filter((a) => a.section === "photos");
  const filmAlbums = albums.filter((a) => a.section === "films");

  // Photos: images with a preview. Films: every video (a placeholder stands in for a missing poster).
  // "All" follows the album order, then each album's own order (files arrive sorted by their order within an album).
  const photos = useMemo(() => {
    const rank = new Map((d.albums ?? []).map((a, i) => [a.id, i]));
    const list = files.filter((f) => f.kind === "image" && f.thumb_url);
    return list
      .map((f, i) => ({ f, i, r: f.album_id && rank.has(f.album_id) ? rank.get(f.album_id)! : Infinity }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.f);
  }, [files, d.albums]);
  const videos = useMemo(() => (mode === "guest" ? files.filter((f) => f.kind === "video" && f.thumb_url) : files.filter((f) => f.kind === "video")), [files, mode]);
  const others = useMemo(() => files.filter((f) => !photos.includes(f) && f.kind !== "video"), [files, photos]);
  const common = useMemo(() => commonFolder(photos.map((f) => f.relative_path)), [photos]);

  // Photo tabs: the photo albums, or (for older deliveries without albums) the upload's subfolders.
  const tabs = useMemo(() => {
    if (photoAlbums.length) {
      const ids = new Set(photoAlbums.map((a) => a.id));
      const list: { key: string; label: string; album?: DeliveryAlbum; match: (f: DeliveryFileView) => boolean }[] = photoAlbums.map((a) => ({
        key: `a:${a.id}`,
        label: a.name,
        album: a,
        match: (f: DeliveryFileView) => f.album_id === a.id,
      }));
      if (mode === "staff" && photos.some((f) => !f.album_id || !ids.has(f.album_id))) {
        list.push({ key: "none", label: "Not in an album", match: (f) => !f.album_id || !ids.has(f.album_id) });
      }
      return list.map((t) => ({ ...t, count: photos.filter(t.match).length })).filter((t) => t.count > 0 || mode === "staff");
    }
    const m = new Map<string, number>();
    for (const f of photos) m.set(setOf(f.relative_path, common), (m.get(setOf(f.relative_path, common)) ?? 0) + 1);
    if (m.size < 2) return [];
    return [...m.entries()].map(([name, count]) => ({
      key: `s:${name}`,
      label: name,
      album: undefined as DeliveryAlbum | undefined,
      count,
      match: (f: DeliveryFileView) => setOf(f.relative_path, common) === name,
    }));
  }, [photoAlbums, photos, common, mode]);

  const [tab, setTabState] = useState<string>("all");
  // Changing album brings its cover into view if the page was scrolled past it.
  const setTab = (key: string) => {
    setTabState(key);
    const cover = document.querySelector(".ux-gal-cover");
    if (cover && key.startsWith("a:") && cover.getBoundingClientRect().bottom < 0) cover.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const activeTab = tabs.find((x) => x.key === tab);
  const shown = useMemo(() => {
    if (tab === "favourites") return photos.filter((f) => f.favourite);
    if (tab === "comments") return photos.filter((f) => openComments.has(f.id));
    return activeTab ? photos.filter(activeTab.match) : photos;
  }, [photos, tab, activeTab, openComments]);
  const favCount = photos.filter((f) => f.favourite).length;
  // Album selection: the client's hearts are the choice, up to the limit.
  const selLimit = d.selection_limit ?? null;
  const selLabel = d.selection_label ?? "album";
  const selSent = !!(selLimit && d.selection_submitted_at);

  // Films: one group per Films album, then any other videos.
  const filmGroups = useMemo(() => {
    const ids = new Set(filmAlbums.map((a) => a.id));
    const groups: { key: string; label: string; album?: DeliveryAlbum; files: DeliveryFileView[] }[] = filmAlbums.map((a) => ({
      key: a.id,
      label: a.name,
      album: a,
      files: videos.filter((f) => f.album_id === a.id),
    }));
    const rest = videos.filter((f) => !f.album_id || !ids.has(f.album_id));
    if (rest.length) groups.push({ key: "rest", label: filmAlbums.length ? "Other videos" : "Videos", files: rest });
    return groups.filter((g) => g.files.length > 0 || mode === "staff");
  }, [filmAlbums, videos, mode]);
  const filmCount = videos.length;
  const showFilms = filmGroups.length > 0;
  const showPhotos = photos.length > 0 || mode === "staff" || !showFilms;

  const [viewer, setViewer] = useState<{ list: DeliveryFileView[]; index: number; album?: DeliveryAlbum } | null>(null);
  const [details, setDetails] = useState<{ title: string; cover: "full" | "split" | "title"; guests: boolean } | null>(null);
  // While staff edit the name and layout, the page shows the unsaved choice (live preview).
  const coverStyle = details?.cover ?? d.cover_style ?? "full";
  const shownTitle = details?.title.trim() || d.title;
  const guestCanDownload = mode === "guest" && !!d.guest_downloads && !!shareToken;
  const [selEdit, setSelEdit] = useState<{ on: boolean; limit: string; label: string } | null>(null);
  const [arranging, setArranging] = useState(false);

  // Opening an album shows that album's cover (chosen by staff, else its first photo).
  const albumCover = activeTab?.album
    ? photos.find((f) => f.id === activeTab.album!.cover_file_id && activeTab.match(f)) ?? photos.find(activeTab.match)
    : undefined;
  const coverSrc = albumCover ? albumCover.preview_url ?? albumCover.thumb_url : d.cover_url;
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<string | null>(null);
  const [shareOpts, setShareOpts] = useState<ShareInfo | null>(null);
  const [sharePw, setSharePw] = useState("");
  const [shareEnd, setShareEnd] = useState("");
  const [zipParts, setZipParts] = useState<{ label: string; urls: string[] } | null>(null);
  const [organising, setOrganising] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [upload, setUpload] = useState<AddTarget | null>(null);

  const lock = d.lock;
  const daysLeft = d.expires_at ? Math.ceil((new Date(d.expires_at).getTime() - Date.now()) / 86_400_000) : Infinity;
  const closingSoon = d.status === "ready" && d.is_visible_to_client && daysLeft > 0 && daysLeft <= 7;
  const canDownload = mode !== "guest" && lock.canDownload;
  const locked = mode === "client" && !lock.canDownload;
  const canUpload = mode === "staff" && d.status === "ready";

  function openUpload(albumId: string | null | "auto") {
    setUpload({ deliveryId: d.id, title: d.title, albums, albumId, published: d.is_visible_to_client });
  }

  async function downloadZip(album?: DeliveryAlbum) {
    const key = album ? `zip:${album.id}` : "zip";
    setBusy(key);
    const res = await getDeliveryZipLink(d.id, album?.id ?? null);
    setBusy(null);
    if (res.error || !res.urls?.length) toast(res.error ?? "Could not prepare the download", "error");
    else if (res.urls.length === 1) window.location.assign(res.urls[0]);
    else setZipParts({ label: album ? album.name : "everything", urls: res.urls });
  }

  async function downloadOne(f: DeliveryFileView, size: "full" | "web" = "full") {
    setBusy(f.id);
    const res = await getDeliveryFileLink(f.id, { size });
    setBusy(null);
    if (res.error || !res.url) toast(res.error ?? "Could not prepare the download", "error");
    else window.location.assign(res.url);
  }

  async function toggleFavourite(f: DeliveryFileView) {
    const on = !f.favourite;
    if (on && selLimit && favCount >= selLimit) {
      toast(`You can choose up to ${selLimit} photos. Remove one to add another.`, "error");
      return;
    }
    setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, favourite: on } : x)));
    setViewer((v) => (v ? { ...v, list: v.list.map((x) => (x.id === f.id ? { ...x, favourite: on } : x)) } : v));
    const res = await setFavourite(d.id, f.id, on);
    if (res.error) {
      setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, favourite: !on } : x)));
      toast(res.error, "error");
    }
  }

  async function openShare(reset = false) {
    setBusy("share");
    const res = reset ? await resetShareLink(d.id) : await getShareLink(d.id);
    if (res.error || !res.url) {
      setBusy(null);
      return toast(res.error ?? "Could not create a link", "error");
    }
    const info = await getShareDetails(d.id);
    setBusy(null);
    setShare(res.url);
    setShareOpts(info.error ? { url: res.url, protected: false, expiresAt: null } : (info as ShareInfo));
    setSharePw("");
    setShareEnd(!info.error && info.expiresAt ? new Date(info.expiresAt).toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" }) : "");
  }

  async function saveShareOptions(change: { password?: string | null; expiresOn?: string | null }, ok: string) {
    setBusy("shareopts");
    const res = await setShareOptions(d.id, change);
    setBusy(null);
    if (res.error) return toast(res.error, "error");
    setShareOpts(res as ShareInfo);
    setSharePw("");
    toast(ok);
  }

  async function guestDownload(f: DeliveryFileView) {
    if (!shareToken) return;
    setBusy(f.id);
    const res = await getGuestFileLink(shareToken, f.id);
    setBusy(null);
    if (res.error || !res.url) toast(res.error ?? "Could not prepare the download", "error");
    else window.location.assign(res.url);
  }

  async function addComment(f: DeliveryFileView, body: string) {
    const res = await addPhotoComment(d.id, f.id, body);
    if (res.error || !res.id) {
      toast(res.error ?? "Could not save your comment", "error");
      return false;
    }
    setComments((list) => [...list, { id: res.id!, file_id: f.id, body: body.trim(), created_at: res.created_at!, resolved_at: null }]);
    toast("Comment sent to the studio");
    return true;
  }

  async function removeComment(c: DeliveryComment) {
    const res = await deletePhotoComment(d.id, c.id);
    if (res.error) return toast(res.error, "error");
    setComments((list) => list.filter((x) => x.id !== c.id));
  }

  async function resolveComment(c: DeliveryComment, done: boolean) {
    const res = await resolvePhotoComment(d.id, c.id, done);
    if (res.error) return toast(res.error, "error");
    setComments((list) => list.map((x) => (x.id === c.id ? { ...x, resolved_at: done ? new Date().toISOString() : null } : x)));
  }

  async function saveDetails(e: React.FormEvent) {
    e.preventDefault();
    if (!details) return;
    setBusy("details");
    const steps: Promise<{ error?: string }>[] = [];
    if (details.title.trim() !== d.title) steps.push(renameDelivery(d.id, details.title));
    if (details.cover !== (d.cover_style ?? "full")) steps.push(setCoverStyle(d.id, details.cover));
    if (details.guests !== !!d.guest_downloads) steps.push(setGuestDownloads(d.id, details.guests));
    const results = await Promise.all(steps);
    setBusy(null);
    const failed = results.find((r) => r.error);
    if (failed) return toast(failed.error!, "error");
    toast("Gallery details saved");
    setDetails(null);
    router.refresh();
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

  async function askForTime() {
    setBusy("time");
    const res = await requestMoreTime(d.id);
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast("Thank you. We've been told and will be in touch.");
      router.refresh();
    }
  }

  async function emailClient() {
    setBusy("notify");
    const res = await notifyDeliveryClient(d.id);
    setBusy(null);
    if (res.error) return toast(res.error, "error");
    const text = {
      sent: "Email sent to the client.",
      skipped: "Email isn't set up in the portal. Use the WhatsApp message instead.",
      failed: "The email failed. Try again, or use the WhatsApp message.",
      no_email: "The client has no email address on file. Use the WhatsApp message instead.",
    } as Record<string, string>;
    toast(text[res.emailed ?? ""] ?? "Done", res.emailed === "sent" ? undefined : "error");
    router.refresh();
  }

  async function whatsappClient() {
    setBusy("wa");
    const res = await galleryWhatsAppLink(d.id);
    setBusy(null);
    if (res.error) return toast(res.error, "error");
    if (!res.url) return toast("The client has no phone number on file. Add one to their profile first.", "error");
    window.open(res.url, "_blank", "noopener,noreferrer");
  }

  async function extend30() {
    setBusy("extend");
    const res = await extendDelivery(d.project_id, d.id, 30);
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast("Extended by 30 days");
      router.refresh();
    }
  }

  async function sendSelection() {
    const ok = await askConfirm({
      title: `Send your ${favCount} photos?`,
      body: `We'll use these ${favCount} photos for your ${selLabel}. After you send them you can't change the choice yourself; contact us if you need to.`,
      confirmLabel: "Send my selection",
    });
    if (!ok) return;
    setBusy("sel");
    const res = await submitDeliverySelection(d.id);
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast(`Thank you. Your ${res.count} photos were sent to the studio.`);
      router.refresh();
    }
  }

  async function downloadSelection() {
    setBusy("zip:sel");
    const res = await getDeliveryZipLink(d.id, "selection");
    setBusy(null);
    if (res.error || !res.urls?.length) toast(res.error ?? "Could not prepare the download", "error");
    else if (res.urls.length === 1) window.location.assign(res.urls[0]);
    else setZipParts({ label: "the client's selection", urls: res.urls });
  }

  async function saveSelection(e: React.FormEvent) {
    e.preventDefault();
    if (!selEdit) return;
    const n = Number(selEdit.limit);
    if (selEdit.on && (!Number.isInteger(n) || n < 1 || n > 3000)) return toast("Choose a number from 1 to 3,000", "error");
    setBusy("selsave");
    const res = await setDeliverySelection(d.id, selEdit.on ? n : null, selEdit.label);
    setBusy(null);
    if (res.error) return toast(res.error, "error");
    toast(selEdit.on ? `The client can now choose ${n} photos` : "Selection switched off");
    setSelEdit(null);
    router.refresh();
  }

  async function reopenSelection() {
    setBusy("selsave");
    const res = await reopenDeliverySelection(d.id);
    setBusy(null);
    if (res.error) return toast(res.error, "error");
    toast("The client can change their selection again");
    setSelEdit(null);
    router.refresh();
  }

  async function linkInvoice(id: string, number: string) {
    setBusy(`inv:${id}`);
    const res = await linkInvoiceToProject(id, d.project_id);
    setBusy(null);
    if (res.error) toast(res.error, "error");
    else {
      toast(`${number} linked to this project`);
      router.refresh();
    }
  }

  async function copyFavouriteNames() {
    const names = photos.filter((f) => (f.fav_count ?? 0) > 0).map((f) => fileName(f.relative_path).replace(/\.[^.]+$/, ""));
    try {
      await navigator.clipboard.writeText(names.join(", "));
      toast(`${names.length} file names copied`);
    } catch {
      toast("Could not copy", "error");
    }
  }

  const date = eventDate ? fmtDate(eventDate) : d.ready_at ? fmtDate(d.ready_at) : null;
  const staffFavs = mode === "staff" ? photos.filter((f) => (f.fav_count ?? 0) > 0).length : 0;
  const unlinked = d.unlinked_invoices ?? [];

  return (
    <div className="ux-gal" onContextMenu={mode !== "staff" && !canDownload ? (e) => e.preventDefault() : undefined}>
      {details && (
        <form className="ux-gal-edit" onSubmit={saveDetails} aria-labelledby="gd-title" data-section="gallery-details">
          <div className="ux-gal-edit-head">
            <h3 id="gd-title">Gallery name and layout</h3>
            <span className="ux-muted">Preview: the page below changes as you choose. Nothing is saved until you press Save.</span>
          </div>
          <label className="ux-field">
            <span>Name the client sees</span>
            <input className="ux-input" autoFocus value={details.title} maxLength={180} onChange={(e) => setDetails({ ...details, title: e.target.value })} data-field="gallery-name" />
          </label>
          <div className="ux-gal-layouts" role="radiogroup" aria-label="Cover layout">
            {([
              ["full", "Full-width photo", "Photo across the page, name below"],
              ["split", "Photo beside the name", "Photo on one side, name and date on the other"],
              ["title", "Name over the photo", "Name and date large across the photo"],
            ] as const).map(([value, label, hint]) => (
              <button
                type="button"
                key={value}
                role="radio"
                aria-checked={details.cover === value}
                className={details.cover === value ? "is-on" : ""}
                onClick={() => setDetails({ ...details, cover: value })}
                data-layout={value}
              >
                <b>{label}</b>
                <span>{hint}</span>
              </button>
            ))}
          </div>
          <label className="ux-tl-check">
            <input type="checkbox" checked={details.guests} onChange={(e) => setDetails({ ...details, guests: e.target.checked })} data-field="guest-downloads" />
            <span>Guests with the share link can download web-size photos <span className="ux-muted">(never the originals)</span></span>
          </label>
          <div className="ux-gal-edit-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setDetails(null)}>Cancel</button>
            <button type="submit" className="ux-btn ux-btn--primary" disabled={busy === "details" || !details.title.trim()}>Save</button>
          </div>
        </form>
      )}

      {coverSrc && (
        <div className={`ux-gal-cover ux-gal-cover--${coverStyle}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img key={coverSrc} src={coverSrc} alt="" />
          {coverStyle === "full" && albumCover && activeTab?.album && <span className="ux-gal-covername">{activeTab.album.name}</span>}
          {coverStyle !== "full" && (
            <div className="ux-gal-covertext">
              {heading && <p className="ux-gal-kicker">{heading}</p>}
              <p className="ux-gal-covertitle">{shownTitle}</p>
              {date && <p className="ux-gal-coverdate">{date}</p>}
              {albumCover && activeTab?.album && <p className="ux-gal-coveralbum">{activeTab.album.name}</p>}
            </div>
          )}
        </div>
      )}

      <header className="ux-gal-head">
        <div>
          {heading && (coverStyle === "full" || !coverSrc) && <p className="ux-gal-kicker">{heading}</p>}
          <h1 className={coverStyle !== "full" && coverSrc ? "ux-visually-hidden" : undefined}>{shownTitle}</h1>
          <p className="ux-muted">
            {date && (coverStyle === "full" || !coverSrc) && <>{date} · </>}
            {photos.length > 0 && <>{photos.length.toLocaleString()} {photos.length === 1 ? "photo" : "photos"}</>}
            {photos.length > 0 && filmCount > 0 && " · "}
            {filmCount > 0 && <>{filmCount} {filmCount === 1 ? "film" : "films"}</>}
            {photos.length === 0 && filmCount === 0 && "Nothing here yet"}
            {mode !== "guest" && d.expires_at && <> · Available until {fmtDate(d.expires_at)}</>}
            {mode === "staff" && (
              <>
                {" · "}
                <button
                  type="button"
                  className="ux-textbtn"
                  onClick={() => {
                    setDetails({ title: d.title, cover: d.cover_style ?? "full", guests: !!d.guest_downloads });
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  data-action="gallery-details"
                >
                  Edit name and layout
                </button>
              </>
            )}
          </p>
        </div>
        <div className="ux-gal-actions">
          {canDownload && d.total_bytes > 0 && (
            <button type="button" className="ux-btn ux-btn--primary" onClick={() => downloadZip()} disabled={busy === "zip"} data-action="download-all">
              {busy === "zip" ? "Preparing…" : `Download all (${formatBytes(d.total_bytes)})`}
            </button>
          )}
          {locked && payHref && <PayToDownload lock={lock} returnTo={`/client/projects/${d.project_id}/gallery/${d.id}`} />}
          {canUpload && (
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => openUpload("auto")} data-action="upload-to-gallery">
              Upload
            </button>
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
              {organising ? "Done" : "Albums"}
            </button>
          )}
          {mode === "staff" && d.status === "ready" && (
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setSelEdit({ on: !!selLimit, limit: String(selLimit ?? 60), label: d.selection_label ?? "printed album" })} data-action="selection-settings">
              Selection
            </button>
          )}
          {mode === "staff" && (
            <button type="button" className="ux-btn ux-btn--secondary" onClick={toggleUnlock} disabled={busy === "unlock"} data-action="toggle-unlock">
              {d.downloads_unlocked ? "Lock downloads" : "Allow downloads now"}
            </button>
          )}
        </div>
      </header>

      {mode === "client" && <PaymentReturn lock={lock} />}
      {mode === "client" && closingSoon && (
        <div className="ux-gal-note ux-gal-sel" role="note" data-note="closing-soon">
          {d.more_time_requested_at ? (
            <span>You asked for more time on {fmtDate(d.more_time_requested_at)}. We&apos;ll be in touch. The gallery currently closes on <b>{fmtDate(d.expires_at!)}</b>.</span>
          ) : (
            <>
              <span>This gallery closes on <b>{fmtDate(d.expires_at!)}</b>{daysLeft <= 1 ? " (tomorrow)" : ` (in ${daysLeft} days)`}. Please download your files before then.</span>
              <button type="button" className="ux-btn ux-btn--secondary" onClick={askForTime} disabled={busy === "time"} data-action="ask-more-time">
                {busy === "time" ? "Sending…" : "Ask for more time"}
              </button>
            </>
          )}
        </div>
      )}
      {mode === "client" && selLimit && (
        <div className={`ux-gal-note ux-gal-sel${selSent ? " ux-gal-note--ok" : ""}`} role="note" data-note="selection">
          {selSent ? (
            <>You sent <b>{favCount}</b> photos for your {selLabel} on {fmtDate(d.selection_submitted_at!)}. Contact us if you need to change them.</>
          ) : (
            <>
              <span>
                <b>Choose your photos for the {selLabel}.</b> Tap ♥ on up to {selLimit}.{" "}
                <span className="ux-gal-selcount">{favCount} of {selLimit} chosen</span>
              </span>
              <button type="button" className="ux-btn ux-btn--primary" onClick={sendSelection} disabled={favCount === 0 || busy === "sel"} data-action="send-selection">
                {busy === "sel" ? "Sending…" : "Send my selection"}
              </button>
            </>
          )}
        </div>
      )}
      {locked && (
        <div className="ux-gal-note" role="note">
          {lock.issued
            ? <>You can view everything now. Downloads of the full-resolution files open once the balance of <b>{money(lock.balance, lock.currency)}</b> on this project is paid.</>
            : <>You can view everything now. Downloads open once this project&apos;s invoice is paid.</>}
        </div>
      )}
      {canDownload && mode === "client" && (
        <div className="ux-gal-note ux-gal-note--ok" role="note">
          Your downloads are open. Download everything at once, one album at a time, or open any photo and choose Download.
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
                : <>downloads locked, because no invoice is linked to this project.</>}
          {selLimit ? (
            <>
              <br />
              Selection for the {selLabel}: <b>{staffFavs} of {selLimit}</b> chosen
              {d.selection_submitted_at ? <>, sent {fmtDate(d.selection_submitted_at)}</> : <>, not sent yet</>}.{" "}
              {staffFavs > 0 && (
                <>
                  <button type="button" className="ux-textbtn" onClick={copyFavouriteNames}>Copy file names</button>
                  {" · "}
                  <button type="button" className="ux-textbtn" onClick={downloadSelection} disabled={busy === "zip:sel"} data-action="download-selection">
                    {busy === "zip:sel" ? "Preparing…" : "Download selection"}
                  </button>
                </>
              )}
            </>
          ) : (
            staffFavs > 0 && (
              <>
                {" "}· Client favourites: <b>{staffFavs}</b>{" "}
                <button type="button" className="ux-textbtn" onClick={copyFavouriteNames}>Copy file names</button>
              </>
            )
          )}
          {d.is_visible_to_client && d.status === "ready" && (
            <>
              <br />
              {d.client_notified_at ? <>Client emailed {fmtShort(d.client_notified_at)}. </> : <>Client not emailed yet. </>}
              <button type="button" className="ux-textbtn" onClick={emailClient} disabled={busy === "notify"} data-action="email-client">
                {busy === "notify" ? "Sending…" : d.client_notified_at ? "Email again" : "Email the client"}
              </button>
              {" · "}
              <button type="button" className="ux-textbtn" onClick={whatsappClient} disabled={busy === "wa"} data-action="whatsapp-client">
                WhatsApp message
              </button>
            </>
          )}
          {openCommentCount > 0 && (
            <>
              <br />
              <b>{openCommentCount} comment{openCommentCount === 1 ? "" : "s"} from the client</b> on photos.{" "}
              <button type="button" className="ux-textbtn" onClick={() => setTab("comments")}>Show them</button>
            </>
          )}
          {d.more_time_requested_at && (
            <>
              <br />
              <b>The client asked for more time</b> {fmtShort(d.more_time_requested_at) === "today" ? "today" : `on ${fmtShort(d.more_time_requested_at)}`}
              {d.expires_at && <> (closes {fmtShort(d.expires_at)})</>}.{" "}
              <button type="button" className="ux-textbtn" onClick={extend30} disabled={busy === "extend"} data-action="extend-30">
                {busy === "extend" ? "Extending…" : "Extend 30 days"}
              </button>
            </>
          )}
          {d.views && d.is_visible_to_client && (
            <>
              <br />
              {d.views.client > 0
                ? <>Client opened it {d.views.client} {d.views.client === 1 ? "time" : "times"} (last {fmtShort(d.views.clientLast)})</>
                : <>The client has not opened it yet</>}
              {" · "}
              {d.views.guest > 0
                ? <>shared-link views: {d.views.guest} (last {fmtShort(d.views.guestLast)})</>
                : <>no shared-link views yet</>}
              {" · "}
              {d.client_downloaded_at ? <>client first downloaded {fmtShort(d.client_downloaded_at)}</> : <>no client downloads yet</>}
            </>
          )}
          {!lock.issued && unlinked.length > 0 && (
            <ul className="ux-gal-link">
              {unlinked.map((i) => (
                <li key={i.id}>
                  <span>
                    {i.invoice_number} · {i.status} · {money(i.total, i.currency)} has no project.
                  </span>{" "}
                  <button type="button" className="ux-textbtn" onClick={() => linkInvoice(i.id, i.invoice_number)} disabled={busy === `inv:${i.id}`} data-action="link-invoice">
                    {busy === `inv:${i.id}` ? "Linking…" : "Link to this project"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {d.pending_count > 0 && (
            <>
              <br />
              {d.pending_count} file(s) did not finish uploading. Use <b>Upload</b> and choose them again to send the rest.
            </>
          )}
        </div>
      )}
      {mode === "guest" && (
        <div className="ux-gal-note" role="note">
          {guestCanDownload
            ? "Shared with you to view. Open any photo and choose Download for a copy to keep."
            : "Shared with you to view. Nothing in this gallery can be downloaded."}
        </div>
      )}

      {showPhotos && showFilms && (
        <nav className="ux-gal-parts" aria-label="Gallery parts">
          <a href="#photos">Photos <span>{photos.length}</span></a>
          <a href="#films">Films <span>{filmCount}</span></a>
        </nav>
      )}

      {mode === "staff" && organising && (
        <AlbumOrganiser
          delivery={d}
          albums={albums}
          selected={selected}
          visible={shown}
          onSelect={setSelected}
          onUpload={canUpload ? (id) => openUpload(id) : undefined}
          onArrange={activeTab?.album && shown.length > 1 ? () => setArranging(true) : undefined}
          arrangeLabel={activeTab?.album?.name}
          onDone={() => router.refresh()}
        />
      )}

      {showPhotos && (
        <section id="photos" className="ux-gal-part" aria-label="Photos">
          {showFilms && <h2 className="ux-gal-parttitle">Photos</h2>}
          {(tabs.length > 0 || mode === "client") && (
            <nav className="ux-gal-tabs" aria-label="Albums">
              <button type="button" className={tab === "all" ? "is-on" : ""} onClick={() => setTab("all")}>
                All <span>{photos.length}</span>
              </button>
              {tabs.map((t) => (
                <button type="button" key={t.key} className={tab === t.key ? "is-on" : ""} onClick={() => setTab(t.key)}>
                  {t.label} <span>{t.count}</span>
                </button>
              ))}
              {mode === "staff" && openCommentCount > 0 && (
                <button type="button" className={tab === "comments" ? "is-on" : ""} onClick={() => setTab("comments")} data-action="comments-tab">
                  Comments <span>{openCommentCount}</span>
                </button>
              )}
              {mode === "client" && (
                <button type="button" className={tab === "favourites" ? "is-on" : ""} onClick={() => setTab("favourites")}>
                  {selLimit ? <>♥ Your selection <span>{favCount} / {selLimit}</span></> : <>♥ Favourites <span>{favCount}</span></>}
                </button>
              )}
            </nav>
          )}

          {activeTab?.album && (canDownload || canUpload) && (
            <div className="ux-gal-albumbar">
              <b>{activeTab.album.name}</b>
              <span className="ux-muted">{shown.length} {shown.length === 1 ? "photo" : "photos"}{shown.length > 0 && <> · {formatBytes(sumBytes(shown))}</>}</span>
              {canDownload && shown.length > 0 && (
                <button type="button" className="ux-textbtn" onClick={() => downloadZip(activeTab.album)} disabled={busy === `zip:${activeTab.album.id}`} data-action="download-album">
                  {busy === `zip:${activeTab.album.id}` ? "Preparing…" : `Download ${activeTab.album.name}`}
                </button>
              )}
              {canUpload && (
                <button type="button" className="ux-textbtn" onClick={() => openUpload(activeTab.album!.id)} data-action="upload-to-album">
                  Upload to {activeTab.album.name}
                </button>
              )}
            </div>
          )}

          {shown.length === 0 ? (
            <p className="ux-muted" style={{ padding: "32px 0" }}>
              {tab === "favourites"
                ? "Tap the heart on a photo to add it to your favourites."
                : canUpload
                  ? activeTab?.album
                    ? `No photos in ${activeTab.album.name} yet. Use "Upload to ${activeTab.album.name}" above.`
                    : 'No photos yet. Choose "Albums" to create albums, then upload into each one.'
                  : "Nothing here yet."}
            </p>
          ) : (
            <JustifiedGrid
              files={shown}
              onOpen={(i) => {
                if (!organising) return setViewer({ list: shown, index: i, album: activeTab?.album });
                const id = shown[i].id;
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              }}
              selected={organising ? selected : undefined}
              onFavourite={mode === "client" && !selSent ? toggleFavourite : undefined}
              onDownload={canDownload && !organising ? (f) => downloadOne(f) : guestCanDownload ? guestDownload : undefined}
              commentCounts={mode !== "guest" ? openComments : undefined}
              staff={mode === "staff"}
            />
          )}
        </section>
      )}

      {showFilms && (
        <section id="films" className="ux-gal-part" aria-label="Films">
          <h2 className="ux-gal-parttitle">Films</h2>
          {mode === "client" && !canDownload && (
            <p className="ux-muted" style={{ marginTop: 8 }}>The films play here once the balance is paid.</p>
          )}
          {filmGroups.map((g) => (
            <div key={g.key} className="ux-films">
              <div className="ux-gal-albumbar">
                <b>{g.label}</b>
                {g.files.length > 0 && <span className="ux-muted">{g.files.length} {g.files.length === 1 ? "film" : "films"} · {formatBytes(sumBytes(g.files))}</span>}
                {canDownload && g.album && g.files.length > 1 && (
                  <button type="button" className="ux-textbtn" onClick={() => downloadZip(g.album)} disabled={busy === `zip:${g.album.id}`}>
                    {busy === `zip:${g.album.id}` ? "Preparing…" : `Download all ${g.label}`}
                  </button>
                )}
                {canUpload && g.album && (
                  <button type="button" className="ux-textbtn" onClick={() => openUpload(g.album!.id)} data-action="upload-to-album">
                    Upload to {g.label}
                  </button>
                )}
              </div>
              {g.files.length === 0 ? (
                <p className="ux-muted" style={{ padding: "12px 0 4px" }}>No films here yet.</p>
              ) : (
                <ul className="ux-film-list">
                  {g.files.map((f, i) => (
                    <li key={f.id} className="ux-film">
                      <button type="button" className="ux-film-poster" onClick={() => setViewer({ list: g.files, index: i })} aria-label={`Play ${filmTitle(f.relative_path)}`}>
                        {f.thumb_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={f.thumb_url} alt="" loading="lazy" draggable={false} />
                        ) : (
                          <span className="ux-film-noposter" aria-hidden="true" />
                        )}
                        <span className="ux-jplay" aria-hidden="true">▶</span>
                      </button>
                      <div className="ux-film-meta">
                        <span className="ux-film-name">{filmTitle(f.relative_path)}</span>
                        <span className="ux-muted">{formatBytes(f.size_bytes)}</span>
                        {canDownload && (
                          <button type="button" className="ux-textbtn" onClick={() => downloadOne(f)} disabled={busy === f.id}>
                            {busy === f.id ? "Preparing…" : "Download"}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </section>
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

      {viewer && viewer.list[viewer.index] && (
        <Lightbox
          files={viewer.list}
          index={viewer.index}
          onIndex={(i) => setViewer((v) => (v ? { ...v, index: i } : v))}
          onClose={() => setViewer(null)}
          mode={mode}
          canDownload={canDownload}
          onDownload={downloadOne}
          onFavourite={mode === "client" && !selSent ? toggleFavourite : undefined}
          favouriteLabel={selLimit ? "selection" : "favourites"}
          onGuestDownload={guestCanDownload ? guestDownload : undefined}
          comments={mode !== "guest" && d.comments !== undefined ? comments : undefined}
          onAddComment={mode === "client" ? addComment : undefined}
          onRemoveComment={mode === "client" ? removeComment : undefined}
          onResolveComment={mode === "staff" ? resolveComment : undefined}
          onCover={
            mode === "staff"
              ? async (f) => {
                  const res = await setDeliveryCover(d.project_id, d.id, f.id);
                  if (res.error) toast(res.error, "error");
                  else {
                    toast("Gallery cover set");
                    router.refresh();
                  }
                }
              : undefined
          }
          albumName={mode === "staff" ? viewer.album?.name : undefined}
          onAlbumCover={
            mode === "staff" && viewer.album
              ? async (f) => {
                  const res = await setAlbumCover(d.id, viewer.album!.id, f.id);
                  if (res.error) toast(res.error, "error");
                  else {
                    toast(`Cover for ${viewer.album!.name} set`);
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
            Send this link to family and friends. They can view the photos without signing in
            {d.guest_downloads ? " and download web-size copies (never the originals)" : ", but cannot download them"}. Send this link,
            not the address in your browser bar. The link stops working when the gallery expires{d.expires_at ? ` (${fmtDate(d.expires_at)})` : ""}.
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
          {shareOpts && (
            <div className="ux-share-opts" data-section="share-options">
              <p className="ux-org-sec">Protect this link</p>
              <p className="ux-muted" style={{ fontSize: 13 }}>
                {shareOpts.protected ? "Guests need a password to open it." : "Anyone with the link can view it."}
                {shareOpts.expiresAt ? ` It stops working after ${fmtDate(shareOpts.expiresAt)}.` : ""}
              </p>
              <form
                className="ux-org-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (sharePw) saveShareOptions({ password: sharePw }, "Password set. Send it to your guests separately.");
                }}
              >
                <input
                  className="ux-input"
                  type="text"
                  autoComplete="off"
                  value={sharePw}
                  maxLength={64}
                  onChange={(e) => setSharePw(e.target.value)}
                  placeholder={shareOpts.protected ? "New password" : "Password (optional)"}
                  aria-label="Link password"
                  data-field="share-password-set"
                />
                <button type="submit" className="ux-btn ux-btn--secondary" disabled={!sharePw || busy === "shareopts"}>
                  {shareOpts.protected ? "Change password" : "Set password"}
                </button>
                {shareOpts.protected && (
                  <button type="button" className="ux-textbtn" onClick={() => saveShareOptions({ password: null }, "Password removed")} disabled={busy === "shareopts"}>
                    Remove password
                  </button>
                )}
              </form>
              <div className="ux-org-row">
                <label className="ux-share-end">
                  <span>Link works until</span>
                  <input className="ux-input" type="date" value={shareEnd} onChange={(e) => setShareEnd(e.target.value)} data-field="share-end" />
                </label>
                <button
                  type="button"
                  className="ux-btn ux-btn--secondary"
                  onClick={() => saveShareOptions({ expiresOn: shareEnd || null }, shareEnd ? "End date saved" : "End date removed")}
                  disabled={busy === "shareopts"}
                >
                  {shareEnd ? "Save date" : "No end date"}
                </button>
              </div>
            </div>
          )}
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
          <h3 id="zp-title">Download {zipParts.label}, in {zipParts.urls.length} parts</h3>
          <p className="ux-muted" style={{ marginTop: 8 }}>This is large, so it comes as {zipParts.urls.length} zip files. Download each one.</p>
          <ul style={{ marginTop: 16, display: "grid", gap: 10 }}>
            {zipParts.urls.map((u, i) => (
              <li key={u}><a className="ux-btn ux-btn--secondary" href={u}>Part {i + 1} of {zipParts.urls.length}</a></li>
            ))}
          </ul>
          <div className="ux-dialog-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setZipParts(null)}>Close</button>
          </div>
        </Dialog>
      )}

      {upload && <UploadDialog projectId={d.project_id} add={upload} onClose={() => setUpload(null)} />}

      {arranging && activeTab?.album && (
        <ArrangeDialog
          title={activeTab.album.name}
          files={shown}
          onClose={() => setArranging(false)}
          onSave={async (ids) => {
            const res = await setFileOrder(d.id, ids);
            if (res.error) {
              toast(res.error, "error");
              return false;
            }
            toast(`Order of ${activeTab.album!.name} saved`);
            router.refresh();
            return true;
          }}
        />
      )}

      {mode === "guest" && <StudioFooter title={d.title} />}

      {selEdit && (
        <Dialog onClose={() => setSelEdit(null)} labelledBy="sel-title">
          <h3 id="sel-title">Album selection</h3>
          <p className="ux-muted" style={{ marginTop: 8 }}>
            Ask the client to choose photos, for example for the printed album. They tap ♥ on each one, then send their choice. You get an email with the file names.
          </p>
          <form onSubmit={saveSelection}>
            <label className="ux-tl-check" style={{ marginTop: 16 }}>
              <input type="checkbox" checked={selEdit.on} onChange={(e) => setSelEdit({ ...selEdit, on: e.target.checked })} />
              The client chooses photos
            </label>
            {selEdit.on && (
              <div className="ux-sel-fields">
                <label className="ux-field">
                  <span>How many</span>
                  <input className="ux-input" type="number" min={1} max={3000} value={selEdit.limit} onChange={(e) => setSelEdit({ ...selEdit, limit: e.target.value })} data-field="selection-limit" />
                </label>
                <label className="ux-field">
                  <span>For the…</span>
                  <input className="ux-input" maxLength={80} value={selEdit.label} onChange={(e) => setSelEdit({ ...selEdit, label: e.target.value })} placeholder="printed album" />
                </label>
              </div>
            )}
            {d.selection_submitted_at && (
              <p style={{ marginTop: 14 }}>
                Sent by the client on {fmtDate(d.selection_submitted_at)}.{" "}
                <button type="button" className="ux-textbtn" onClick={reopenSelection} disabled={busy === "selsave"}>Let them change it</button>
              </p>
            )}
            <div className="ux-dialog-actions">
              <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setSelEdit(null)}>Cancel</button>
              <button type="submit" className="ux-btn ux-btn--primary" disabled={busy === "selsave"}>Save</button>
            </div>
          </form>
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
  onDownload,
  staff,
  selected,
  commentCounts,
}: {
  files: DeliveryFileView[];
  onOpen: (i: number) => void;
  onFavourite?: (f: DeliveryFileView) => void;
  onDownload?: (f: DeliveryFileView) => void;
  staff: boolean;
  selected?: Set<string>;
  /** open comments per photo */
  commentCounts?: Map<string, number>;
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
              <div key={it.id} className={`ux-jitem${selected?.has(f.id) ? " is-selected" : ""}${staff && f.hidden ? " is-hidden" : ""}`} style={{ width: it.width }}>
                {staff && f.hidden && <span className="ux-jhidden">Hidden</span>}
                {(commentCounts?.get(f.id) ?? 0) > 0 && (
                  <span className="ux-jnote" title="Comments">✎ {commentCounts!.get(f.id)}</span>
                )}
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
                {onDownload && (
                  <button type="button" className="ux-jdl" aria-label={`Download ${fileName(f.relative_path)}`} title="Download" onClick={() => onDownload(f)}>
                    ↓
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
  onAlbumCover,
  albumName,
  favouriteLabel = "favourites",
  onGuestDownload,
  comments,
  onAddComment,
  onRemoveComment,
  onResolveComment,
}: {
  files: DeliveryFileView[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  mode: Mode;
  canDownload: boolean;
  onDownload: (f: DeliveryFileView, size?: "full" | "web") => void;
  onFavourite?: (f: DeliveryFileView) => void;
  onCover?: (f: DeliveryFileView) => void;
  onAlbumCover?: (f: DeliveryFileView) => void;
  albumName?: string;
  favouriteLabel?: "favourites" | "selection";
  onGuestDownload?: (f: DeliveryFileView) => void;
  /** comments on photos (undefined: comments not available here) */
  comments?: DeliveryComment[];
  onAddComment?: (f: DeliveryFileView, body: string) => Promise<boolean>;
  onRemoveComment?: (c: DeliveryComment) => void;
  onResolveComment?: (c: DeliveryComment, done: boolean) => void;
}) {
  const f = files[index];
  const [notesOpen, setNotesOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const notes = (comments ?? []).filter((c) => c.file_id === f.id);
  const openNotes = notes.filter((c) => !c.resolved_at).length;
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
        <span className="ux-lb-name" id="lb-name">{f.kind === "video" ? filmTitle(f.relative_path) : fileName(f.relative_path)}</span>
        <span className="ux-lb-tools">
          {f.kind === "image" && (
            <button type="button" onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>{playing ? "Pause" : "Slideshow"}</button>
          )}
          {onFavourite && (
            <button type="button" className={f.favourite ? "is-on" : ""} aria-pressed={!!f.favourite} onClick={() => onFavourite(f)}>
              ♥ {favouriteLabel === "selection" ? (f.favourite ? "In your selection" : "Add to selection") : f.favourite ? "Favourite" : "Add to favourites"}
            </button>
          )}
          {onAlbumCover && f.kind === "image" && (
            <button type="button" onClick={() => onAlbumCover(f)} data-action="set-album-cover">Cover of {albumName}</button>
          )}
          {onCover && f.kind === "image" && (
            <button type="button" onClick={() => onCover(f)} data-action="set-gallery-cover">{onAlbumCover ? "Gallery cover" : "Set as cover"}</button>
          )}
          {comments && (onAddComment || notes.length > 0) && (
            <button type="button" className={notesOpen ? "is-on" : ""} aria-pressed={notesOpen} onClick={() => setNotesOpen((o) => !o)} data-action="comments">
              {onAddComment ? "Comment" : "Comments"}{notes.length > 0 ? ` (${openNotes || notes.length})` : ""}
            </button>
          )}
          {onGuestDownload && f.kind === "image" && (
            <button type="button" onClick={() => onGuestDownload(f)} title="Web-size copy" data-action="guest-download">Download</button>
          )}
          {canDownload && <button type="button" onClick={() => onDownload(f)} title="Full resolution">Download</button>}
          {canDownload && f.kind === "image" && f.preview_url && f.preview_url !== f.thumb_url && (
            <button type="button" onClick={() => onDownload(f, "web")} title="Smaller copy for WhatsApp and Instagram" data-action="download-web">Web size</button>
          )}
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
              <p>{mode === "guest" ? "Films play in the client's own gallery." : canDownload ? "Loading film…" : "This film plays once the balance is paid."}</p>
            </div>
          )
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={f.id} src={f.preview_url ?? f.thumb_url ?? ""} alt={fileName(f.relative_path)} draggable={false} />
        )}
        <button type="button" className="ux-lb-nav ux-lb-next" onClick={next} aria-label="Next">›</button>
      </div>
      {notesOpen && comments && (
        <div className="ux-lb-notes" data-section="photo-comments">
          {notes.length === 0 && <p className="ux-lb-notes-empty">No comments on this photo yet.</p>}
          {notes.map((c) => (
            <div key={c.id} className={`ux-lb-note${c.resolved_at ? " is-done" : ""}`}>
              <p>{c.body}</p>
              <span className="ux-lb-note-meta">
                {c.author ? `${c.author} · ` : ""}
                {new Date(c.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                {c.resolved_at && " · done"}
                {onResolveComment && (
                  <button type="button" onClick={() => onResolveComment(c, !c.resolved_at)} data-action="resolve-comment">
                    {c.resolved_at ? "Reopen" : "Mark done"}
                  </button>
                )}
                {onRemoveComment && !c.resolved_at && (
                  <button type="button" onClick={() => onRemoveComment(c)}>Remove</button>
                )}
              </span>
            </div>
          ))}
          {onAddComment && (
            <form
              className="ux-lb-note-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!draft.trim()) return;
                setSending(true);
                const ok = await onAddComment(f, draft);
                setSending(false);
                if (ok) setDraft("");
              }}
            >
              <textarea
                value={draft}
                maxLength={1000}
                rows={2}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="A note for the studio about this photo, e.g. brighten it, or crop out the man on the left"
                aria-label="Comment on this photo"
                data-field="photo-comment"
              />
              <button type="submit" disabled={sending || !draft.trim()}>{sending ? "Sending…" : "Send"}</button>
            </form>
          )}
        </div>
      )}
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
  onUpload,
  onArrange,
  arrangeLabel,
  onDone,
}: {
  delivery: Delivery;
  albums: DeliveryAlbum[];
  selected: Set<string>;
  visible: DeliveryFileView[];
  onSelect: (s: Set<string>) => void;
  onUpload?: (albumId: string) => void;
  onArrange?: () => void;
  arrangeLabel?: string;
  onDone: () => void;
}) {
  const { toast, confirm: askConfirm } = useFeedback();
  const [name, setName] = useState("");
  const [section, setSection] = useState<AlbumSection>("photos");
  const [target, setTarget] = useState<string>(albums[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string; section: AlbumSection } | null>(null);
  const [setChoice, setSetChoice] = useState("");
  const [sources, setSources] = useState<{ id: string; title: string; albums: { name: string; section: AlbumSection }[] }[] | null>(null);
  useEffect(() => {
    if (!albums.some((a) => a.id === target)) setTarget(albums[0]?.id ?? "");
  }, [albums, target]);
  useEffect(() => {
    listAlbumSources(d.id).then((r) => setSources(r.sources ?? [])).catch(() => setSources([]));
  }, [d.id]);

  async function addSet() {
    const list = setChoice.startsWith("t:")
      ? ALBUM_TEMPLATES.find((t) => t.key === setChoice.slice(2))?.albums
      : sources?.find((x) => x.id === setChoice.slice(2))?.albums;
    if (!list?.length) return;
    setBusy(true);
    const res = await addAlbums(d.id, list);
    setBusy(false);
    if (res.error) return toast(res.error, "error");
    toast(res.added ? `${res.added} album${res.added === 1 ? "" : "s"} added` : "Those albums are already here");
    setSetChoice("");
    onDone();
  }

  async function hide(hidden: boolean) {
    if (!selected.size) return toast("Click photos to select them first", "error");
    const ok = await run(() => setFilesHidden(d.id, [...selected], hidden), hidden ? `${selected.size} hidden from the client` : `${selected.size} shown to the client again`);
    if (ok) onSelect(new Set());
  }

  async function remove() {
    if (!selected.size) return toast("Click photos to select them first", "error");
    const yes = await askConfirm({
      title: `Delete ${selected.size} photo${selected.size === 1 ? "" : "s"} for good?`,
      body: "They are removed from the gallery and from storage, and cannot be brought back. To keep them but stop the client seeing them, use Hide instead.",
      confirmLabel: "Delete for good",
      destructive: true,
    });
    if (!yes) return;
    const ok = await run(() => deleteDeliveryFiles(d.id, [...selected]), `${selected.size} deleted`);
    if (ok) onSelect(new Set());
  }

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
    const res = await createAlbum(d.id, n, section);
    if (res.error) return toast(res.error, "error");
    setName("");
    if (res.id) setTarget(res.id);
    // New album with photos already picked: put them straight in.
    if (res.id && selected.size) {
      await moveFilesToAlbum(d.id, [...selected], res.id);
      onSelect(new Set());
    }
    toast(`${section === "films" ? "Films album" : "Album"} "${n}" created${onUpload ? ". Use Upload next to it to add files." : ""}`);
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
        <input
          className="ux-input"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          placeholder={section === "films" ? "New films album, e.g. Highlights" : "New album, e.g. Ceremony"}
          aria-label="New album name"
        />
        <select className="ux-input ux-org-section" value={section} onChange={(e) => setSection(e.target.value as AlbumSection)} aria-label="Part of the gallery" data-field="album-section">
          <option value="photos">Photos</option>
          <option value="films">Films</option>
        </select>
        <button type="submit" className="ux-btn ux-btn--secondary" disabled={!name.trim()} data-action="create-album">Create album</button>
      </form>

      <div className="ux-org-row">
        <select className="ux-input" value={setChoice} onChange={(e) => setSetChoice(e.target.value)} aria-label="Add a set of albums" data-field="album-set">
          <option value="">Add a set of albums…</option>
          <optgroup label="Standard sets">
            {ALBUM_TEMPLATES.map((t) => (
              <option key={t.key} value={`t:${t.key}`}>{t.label}: {t.albums.map((a) => a.name).join(", ")}</option>
            ))}
          </optgroup>
          {sources && sources.length > 0 && (
            <optgroup label="Same albums as a past gallery">
              {sources.map((x) => (
                <option key={x.id} value={`g:${x.id}`}>{x.title}: {x.albums.map((a) => a.name).join(", ")}</option>
              ))}
            </optgroup>
          )}
        </select>
        <button type="button" className="ux-btn ux-btn--secondary" onClick={addSet} disabled={busy || !setChoice} data-action="add-album-set">Add albums</button>
      </div>

      {(["photos", "films"] as const).map((sec) => {
        const list = albums.filter((a) => a.section === sec);
        if (list.length === 0) return null;
        return (
        <div key={sec}>
        <p className="ux-org-sec">{sec === "photos" ? "Photos" : "Films"}</p>
        <ul className="ux-org-albums">
          {list.map((a) => {
            const i = albums.indexOf(a);
            return (
            <li key={a.id}>
              <span>{a.name}</span>
              {onUpload && <button type="button" className="ux-textbtn" onClick={() => onUpload(a.id)} data-action="organiser-upload">Upload</button>}
              <button type="button" className="ux-textbtn" disabled={busy || i === 0} onClick={() => run(() => moveAlbum(d.id, a.id, -1))} aria-label={`Move ${a.name} earlier`}>↑</button>
              <button type="button" className="ux-textbtn" disabled={busy || i === albums.length - 1} onClick={() => run(() => moveAlbum(d.id, a.id, 1))} aria-label={`Move ${a.name} later`}>↓</button>
              <button type="button" className="ux-textbtn" onClick={() => setRenaming({ id: a.id, name: a.name, section: a.section })}>Edit</button>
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
            );
          })}
        </ul>
        </div>
        );
      })}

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
      <div className="ux-org-row ux-org-tools">
        <button type="button" className="ux-textbtn" onClick={() => hide(true)} disabled={busy || selected.size === 0} data-action="hide-selected">Hide selected</button>
        <button type="button" className="ux-textbtn" onClick={() => hide(false)} disabled={busy || selected.size === 0} data-action="show-selected">Show selected</button>
        <button type="button" className="ux-textbtn ux-textbtn--danger" onClick={remove} disabled={busy || selected.size === 0} data-action="delete-selected">Delete selected</button>
        {onArrange && (
          <button type="button" className="ux-btn ux-btn--secondary" onClick={onArrange} disabled={busy} data-action="arrange">
            Arrange {arrangeLabel ?? "photos"}
          </button>
        )}
      </div>
      <p className="ux-muted" style={{ fontSize: 13 }}>
        Upload straight into an album with its Upload link. Click photos to select them, then move, hide or delete them. Open an album tab, then Arrange, to set the order clients see. Hidden photos stay here for you but clients and share links never see them.
      </p>

      {renaming && (
        <Dialog onClose={() => setRenaming(null)} labelledBy="rn-title">
          <h3 id="rn-title">Edit album</h3>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run(() => renameAlbum(d.id, renaming.id, renaming.name, renaming.section), "Album saved")) setRenaming(null);
            }}
          >
            <input className="ux-input" style={{ marginTop: 16, width: "100%" }} value={renaming.name} maxLength={80} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} aria-label="Album name" />
            <select className="ux-input" style={{ marginTop: 10, width: "100%" }} value={renaming.section} onChange={(e) => setRenaming({ ...renaming, section: e.target.value as AlbumSection })} aria-label="Part of the gallery">
              <option value="photos">Photos</option>
              <option value="films">Films</option>
            </select>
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

// ── Standard album sets ─────────────────────────────────────────────────────
const ALBUM_TEMPLATES: { key: string; label: string; albums: { name: string; section: AlbumSection }[] }[] = [
  {
    key: "wedding",
    label: "Wedding",
    albums: [
      { name: "Makeover", section: "photos" },
      { name: "Ceremony", section: "photos" },
      { name: "Reception", section: "photos" },
      { name: "Couple", section: "photos" },
      { name: "Family", section: "photos" },
      { name: "Highlights", section: "films" },
      { name: "Feature film", section: "films" },
      { name: "Full video", section: "films" },
    ],
  },
  {
    key: "introduction",
    label: "Introduction or Kukyala",
    albums: [
      { name: "Makeover", section: "photos" },
      { name: "Arrival", section: "photos" },
      { name: "Ceremony", section: "photos" },
      { name: "Couple", section: "photos" },
      { name: "Family", section: "photos" },
      { name: "Highlights", section: "films" },
      { name: "Full video", section: "films" },
    ],
  },
  {
    key: "portraits",
    label: "Portrait session",
    albums: [
      { name: "Portraits", section: "photos" },
      { name: "Highlights", section: "films" },
    ],
  },
];

// ── Arrange photos (drag, or the arrows on a phone) ─────────────────────────
function ArrangeDialog({ title, files, onSave, onClose }: { title: string; files: DeliveryFileView[]; onSave: (ids: string[]) => Promise<boolean>; onClose: () => void }) {
  const [order, setOrder] = useState(files);
  const [dragging, setDragging] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const move = (from: number, to: number) =>
    setOrder((list) => {
      if (to < 0 || to >= list.length || from === to) return list;
      const next = [...list];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x);
      return next;
    });
  return (
    <Dialog onClose={onClose} labelledBy="arr-title" fullscreen>
      <div className="ux-arr">
        <header className="ux-arr-head">
          <h3 id="arr-title">Arrange {title}</h3>
          <span className="ux-muted">Drag photos into the order your client should see them, or use the arrows.</span>
          <span className="ux-arr-actions">
            <button type="button" className="ux-btn ux-btn--secondary" onClick={() => setOrder([...files].sort((a, b) => (a.relative_path < b.relative_path ? -1 : 1)))}>By file name</button>
            <button type="button" className="ux-btn ux-btn--secondary" onClick={onClose}>Cancel</button>
            <button
              type="button"
              className="ux-btn ux-btn--primary"
              disabled={saving}
              data-action="save-order"
              onClick={async () => {
                setSaving(true);
                const ok = await onSave(order.map((f) => f.id));
                setSaving(false);
                if (ok) onClose();
              }}
            >
              {saving ? "Saving…" : "Save order"}
            </button>
          </span>
        </header>
        <ol className="ux-arr-grid">
          {order.map((f, i) => (
            <li
              key={f.id}
              draggable
              className={dragging === i ? "is-dragging" : ""}
              onDragStart={(e) => {
                setDragging(i);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragging !== null && dragging !== i) {
                  move(dragging, i);
                  setDragging(i);
                }
              }}
              onDragEnd={() => setDragging(null)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={f.thumb_url ?? ""} alt={fileName(f.relative_path)} draggable={false} />
              <span className="ux-arr-num">{i + 1}</span>
              <span className="ux-arr-arrows">
                <button type="button" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label="Earlier">←</button>
                <button type="button" onClick={() => move(i, i + 1)} disabled={i === order.length - 1} aria-label="Later">→</button>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  );
}

// ── Studio footer on shared galleries ───────────────────────────────────────
// Guests at an event are the studio's next clients: say who made the gallery
// and give them one tap to ask about their own event.
function StudioFooter({ title }: { title: string }) {
  const phone = SCH_BRAND.phone.replace(/[^0-9]/g, "");
  const msg = `Hello Synergy, I've just seen the photos from "${title}" and I'd like to ask about my own event.`;
  return (
    <footer className="ux-gal-studio" data-section="studio-footer">
      <div>
        <p className="ux-gal-kicker">Photos and films by</p>
        <p className="ux-gal-studio-name">Synergy Capture Films</p>
        <p className="ux-muted">Weddings, introductions, birthdays and corporate events, photographed and filmed in Uganda.</p>
      </div>
      <div className="ux-gal-studio-actions">
        <a className="ux-btn ux-btn--primary" href={`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noopener noreferrer" data-action="book-whatsapp">
          Book your event on WhatsApp
        </a>
        <a className="ux-btn ux-btn--secondary" href={`https://${SCH_BRAND.website}`} target="_blank" rel="noopener noreferrer">
          See our work
        </a>
      </div>
    </footer>
  );
}
