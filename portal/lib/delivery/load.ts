// Server-side loaders for delivery galleries. SERVER ONLY.
//
// Signed-in pages read with the caller's own session, so row-level security
// decides what comes back (staff: everything; client: finished, published,
// unexpired deliveries on their own project). The guest share page reads with
// the service role after resolving its token. Image links are signed only for
// rows that were returned. Originals are signed only by the download actions,
// which the database allows once the project's invoices are cleared.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { createClient } from "@/lib/supabase/server";
import { presignUrl, r2Config, type R2Config } from "@/lib/delivery/r2";
import { deliveryPreviewKey, deliveryThumbKey } from "@/lib/delivery/rules";
import { openInvoices } from "@/lib/finance/open-invoices";
import { onlinePaymentCurrencies } from "@/lib/finance/payments";
import type { Delivery, DeliveryAlbum, DeliveryComment, DeliveryFileView, DeliveryLock } from "@/lib/types";
import { cookies } from "next/headers";
import { shareExpired, unlockCookieName, unlockValid } from "@/lib/delivery/share-password";
import { readShareToken, shareSecret, shareToken } from "@/lib/delivery/share-token";

type Supa = Awaited<ReturnType<typeof createClient>> | SupabaseClient;
const IMAGE_LINK_SECONDS = 60 * 60 * 3;
const DELIVERY_COLS =
  "id, project_id, title, status, is_visible_to_client, downloads_unlocked, cover_file_id, file_count, total_bytes, created_at, ready_at, published_at, expires_at, purged_at";
const FILE_COLS =
  "id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, thumb_key, preview_key, width, height, status, album_id";

// Columns from migration 047; read separately so galleries still open before it is run.
const SELECTION_COLS = "selection_limit, selection_label, selection_submitted_at, client_downloaded_at";

// Columns from migration 048 (client messages), read the same way.
const MESSAGE_COLS = "client_notified_at, more_time_requested_at";
// Columns from migration 050.
const EXTRA_COLS = "guest_downloads, cover_style";

async function extrasOf(supabase: Supa, deliveryId: string) {
  const { data, error } = await supabase.from("deliveries").select(EXTRA_COLS).eq("id", deliveryId).maybeSingle();
  return error || !data ? {} : (data as { guest_downloads: boolean; cover_style: "full" | "split" | "title" });
}

async function selectionOf(supabase: Supa, deliveryId: string) {
  const { data, error } = await supabase.from("deliveries").select(SELECTION_COLS).eq("id", deliveryId).maybeSingle();
  const { data: msg, error: msgError } = await supabase.from("deliveries").select(MESSAGE_COLS).eq("id", deliveryId).maybeSingle();
  return {
    ...(error || !data ? {} : (data as { selection_limit: number | null; selection_label: string | null; selection_submitted_at: string | null; client_downloaded_at: string | null })),
    ...(msgError || !msg ? {} : (msg as { client_notified_at: string | null; more_time_requested_at: string | null })),
    ...(await extrasOf(supabase, deliveryId)),
  };
}

/** Comments on photos: the client's own, or (staff) everyone's with the author's name. */
async function commentsOf(supabase: Supa, deliveryId: string, isStaff: boolean): Promise<DeliveryComment[] | undefined> {
  const { data, error } = await supabase
    .from("delivery_comments")
    .select("id, file_id, user_id, body, created_at, resolved_at")
    .eq("delivery_id", deliveryId)
    .order("created_at")
    .limit(2000);
  if (error) return undefined; // before migration 050
  let names = new Map<string, string>();
  if (isStaff && data?.length) {
    const { data: people } = await supabase.from("profiles").select("id, full_name, email").in("id", [...new Set(data.map((c) => c.user_id))]);
    names = new Map((people ?? []).map((p) => [p.id, p.full_name || p.email || "Client"]));
  }
  return (data ?? []).map((c) => ({ id: c.id, file_id: c.file_id, body: c.body, created_at: c.created_at, resolved_at: c.resolved_at, author: isStaff ? names.get(c.user_id) ?? "Client" : undefined }));
}

/** Count an opening of the gallery (client or share-link guest). Best effort, never blocks the page. */
async function recordView(deliveryId: string, audience: "client" | "guest") {
  try {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    await createAdminClient().rpc("record_delivery_view", { p_delivery_id: deliveryId, p_audience: audience });
  } catch {
    /* before migration 047, or a transient error */
  }
}

async function viewsOf(supabase: Supa, deliveryId: string): Promise<Delivery["views"]> {
  const { data, error } = await supabase.from("delivery_view_counts").select("audience, views, last_seen_at").eq("delivery_id", deliveryId).limit(1000);
  if (error) return undefined;
  const out = { client: 0, guest: 0, clientLast: null as string | null, guestLast: null as string | null };
  for (const r of data ?? []) {
    const who = r.audience === "guest" ? "guest" : "client";
    out[who] += r.views;
    const k = who === "guest" ? "guestLast" : "clientLast";
    if (!out[k] || r.last_seen_at > out[k]!) out[k] = r.last_seen_at;
  }
  return out;
}

type FileRow = {
  id: string;
  delivery_id: string;
  project_id: string;
  relative_path: string;
  size_bytes: number | string;
  content_type: string;
  kind: DeliveryFileView["kind"];
  thumb_key: string | null;
  preview_key: string | null;
  width: number | null;
  height: number | null;
  status: DeliveryFileView["status"];
  album_id: string | null;
  position?: number | null;
  hidden?: boolean;
};

/** What the project still owes, from its issued invoices and settled payments. */
export async function projectLock(supabase: Supa, projectId: string): Promise<Omit<DeliveryLock, "unlocked" | "canDownload">> {
  const { data: invoices } = await supabase
    .from("invoices")
    .select("id, invoice_number, status, total, currency, due_date")
    .eq("project_id", projectId)
    .not("status", "in", "(draft,cancelled)");
  const issued = invoices ?? [];
  const ids = issued.map((i) => i.id);
  const { data: settled } = ids.length
    ? await supabase.from("payments").select("invoice_id, amount").in("invoice_id", ids).not("paid_at", "is", null)
    : { data: [] as { invoice_id: string; amount: number | string }[] };
  const open = openInvoices(issued, settled ?? [], new Date().toISOString().slice(0, 10));
  return {
    issued: issued.length > 0,
    cleared: issued.length > 0 && open.length === 0,
    balance: open.reduce((a, i) => a + i.balance, 0),
    currency: open[0]?.currency ?? issued[0]?.currency ?? "UGX",
    payInvoiceId: open[0]?.id ?? null,
    payInvoiceNumber: open[0]?.invoice_number ?? null,
    payInvoiceBalance: open[0]?.balance ?? 0,
    openCount: open.length,
    payOnline: !!process.env.PAYSTACK_SECRET_KEY && !!open[0] && onlinePaymentCurrencies(process.env.PAYSTACK_CURRENCY).includes(String(open[0].currency ?? "").toUpperCase()),
  };
}

function signFile(cfg: R2Config | null, f: FileRow): DeliveryFileView {
  const ok = (key: string | null, expected: string) => !!cfg && !!key && key === expected;
  const thumbOk = ok(f.thumb_key, deliveryThumbKey(f.project_id, f.delivery_id, f.id));
  const previewOk = ok(f.preview_key, deliveryPreviewKey(f.project_id, f.delivery_id, f.id));
  const sign = (key: string) => presignUrl(cfg!, "GET", key, { expiresIn: IMAGE_LINK_SECONDS });
  const thumb_url = thumbOk ? sign(f.thumb_key!) : null;
  // Previews are web-size; originals are never signed here (downloads are separate and locked until paid).
  const preview_url = previewOk ? sign(f.preview_key!) : thumb_url;
  return {
    id: f.id,
    delivery_id: f.delivery_id,
    relative_path: f.relative_path,
    size_bytes: Number(f.size_bytes),
    content_type: f.content_type,
    kind: f.kind,
    status: f.status,
    width: f.width,
    height: f.height,
    album_id: f.album_id,
    position: f.position ?? null,
    hidden: f.hidden === true,
    thumb_url,
    preview_url,
  };
}

// Columns from migration 049; dropped automatically before it is run.
const ORDER_COLS = ", position, hidden";

async function allFiles(supabase: Supa, filter: { deliveryIds: string[]; readyOnly?: boolean; visibleOnly?: boolean }): Promise<FileRow[]> {
  const out: FileRow[] = [];
  let cols = FILE_COLS + ORDER_COLS;
  for (let from = 0; from < 20000; from += 1000) {
    const query = (c: string) => {
      let q = supabase.from("delivery_files").select(c).in("delivery_id", filter.deliveryIds);
      if (filter.readyOnly) q = q.eq("status", "ready");
      return q.order("relative_path").range(from, from + 999);
    };
    let { data, error } = await query(cols);
    if (error && cols !== FILE_COLS) {
      cols = FILE_COLS;
      ({ data, error } = await query(cols));
    }
    if (!data || data.length === 0) break;
    out.push(...(data as unknown as FileRow[]));
    if (data.length < 1000) break;
  }
  // Staff-arranged photos first in their order, the rest by name.
  out.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || (a.relative_path < b.relative_path ? -1 : a.relative_path > b.relative_path ? 1 : 0));
  return filter.visibleOnly ? out.filter((f) => !f.hidden) : out;
}

function coverOf(files: FileRow[], coverId: string | null): FileRow | undefined {
  return (coverId && files.find((f) => f.id === coverId && f.thumb_key)) || files.find((f) => f.kind === "image" && f.thumb_key);
}

async function albumsOf(supabase: Supa, deliveryId: string) {
  // Newest columns first; older databases (before migrations 046 / 045) get what they have.
  type Row = { id: string; name: string; section?: string; cover_file_id?: string | null };
  let data: Row[] | null = null;
  for (const cols of ["id, name, section, cover_file_id", "id, name, section", "id, name"]) {
    const res = await supabase.from("delivery_albums").select(cols).eq("delivery_id", deliveryId).order("position").order("created_at");
    if (!res.error) {
      data = res.data as unknown as Row[];
      break;
    }
  }
  return (data ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    section: a.section === "films" ? "films" : "photos",
    cover_file_id: a.cover_file_id ?? null,
  })) as DeliveryAlbum[];
}

/** Deliveries on a project page: cover, counts and lock state, no full file lists. */
export async function loadProjectDeliveries(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectId: string,
  viewer: { isStaff: boolean }
): Promise<{ deliveries: Delivery[]; configured: boolean }> {
  const cfg = r2Config();
  const { data: rows } = await supabase
    .from("deliveries")
    .select(DELIVERY_COLS)
    .eq("project_id", projectId)
    .neq("status", "deleted")
    .order("created_at", { ascending: false });
  if (!rows || rows.length === 0) return { deliveries: [], configured: !!cfg };

  const files = await allFiles(supabase, { deliveryIds: rows.map((r) => r.id) });
  const lock = await projectLock(supabase, projectId);
  const favCounts = new Map<string, number>();
  if (viewer.isStaff) {
    const { data: favs } = await supabase.from("delivery_favourites").select("delivery_id").in("delivery_id", rows.map((r) => r.id));
    for (const f of favs ?? []) favCounts.set(f.delivery_id, (favCounts.get(f.delivery_id) ?? 0) + 1);
  }

  const deliveries: Delivery[] = rows.map((r) => {
    const mine = files.filter((f) => f.delivery_id === r.id);
    const ready = mine.filter((f) => f.status === "ready");
    const cover = coverOf(ready, r.cover_file_id);
    const unlocked = r.downloads_unlocked || lock.cleared;
    return {
      ...r,
      total_bytes: Number(r.total_bytes),
      uploaded_count: ready.length,
      pending_count: mine.length - ready.length,
      pending_bytes: mine.filter((f) => f.status !== "ready").reduce((a, f) => a + Number(f.size_bytes), 0),
      all_bytes: mine.reduce((a, f) => a + Number(f.size_bytes), 0),
      cover_url: cover ? signFile(cfg, cover).thumb_url : null,
      favourites: favCounts.get(r.id) ?? 0,
      lock: { ...lock, unlocked: r.downloads_unlocked, canDownload: viewer.isStaff || unlocked },
      files: [],
    } as Delivery;
  });
  return { deliveries, configured: !!cfg };
}

/** One delivery with every file, for the gallery page of a signed-in viewer. */
export async function loadDeliveryGallery(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectId: string,
  deliveryId: string,
  viewer: { isStaff: boolean; userId: string }
): Promise<Delivery | null> {
  const cfg = r2Config();
  const { data: r } = await supabase.from("deliveries").select(DELIVERY_COLS).eq("id", deliveryId).eq("project_id", projectId).maybeSingle();
  if (!r || r.status === "deleted") return null;

  const lock = await projectLock(supabase, projectId);
  // The client's own permission comes from the database, not from this page.
  let canDownload = viewer.isStaff;
  if (!viewer.isStaff) {
    const { data } = await supabase.rpc("delivery_downloads_allowed", { p_delivery_id: deliveryId });
    canDownload = data === true;
  }
  const files = await allFiles(supabase, { deliveryIds: [deliveryId], readyOnly: true });
  const selection = await selectionOf(supabase, deliveryId);
  if (!viewer.isStaff) await recordView(deliveryId, "client");
  const viewStats = viewer.isStaff ? await viewsOf(supabase, deliveryId) : undefined;

  const { data: favs } = await supabase.from("delivery_favourites").select("file_id, user_id").eq("delivery_id", deliveryId);
  const mine = new Set((favs ?? []).filter((f) => f.user_id === viewer.userId).map((f) => f.file_id));
  const counts = new Map<string, number>();
  for (const f of favs ?? []) counts.set(f.file_id, (counts.get(f.file_id) ?? 0) + 1);

  const views = files.map((f) => ({
    ...signFile(cfg, f),
    favourite: mine.has(f.id),
    fav_count: viewer.isStaff ? counts.get(f.id) ?? 0 : undefined,
  }));
  const cover = coverOf(files, r.cover_file_id);
  let shareUrl: string | null = null;
  const { data: share } = await supabase.from("delivery_shares").select("id").eq("delivery_id", deliveryId).is("revoked_at", null).maybeSingle();
  const secret = shareSecret();
  if (share?.id && secret) shareUrl = `/g/${shareToken(share.id, secret)}`;

  // Staff: invoices of this client that are not linked to any project, so a
  // paid invoice can be attached here and open the downloads.
  let unlinked: Delivery["unlinked_invoices"] = undefined;
  if (viewer.isStaff && !lock.issued) {
    const { data: project } = await supabase.from("projects").select("client_id").eq("id", projectId).maybeSingle();
    if (project?.client_id) {
      const { data: inv } = await supabase
        .from("invoices")
        .select("id, invoice_number, status, total, currency, issue_date")
        .eq("client_id", project.client_id)
        .is("project_id", null)
        .not("status", "in", "(draft,cancelled)")
        .order("issue_date", { ascending: false })
        .limit(10);
      unlinked = (inv ?? []).map((i) => ({ ...i, total: Number(i.total) }));
    }
  }
  const { count: pendingCount } = viewer.isStaff
    ? await supabase.from("delivery_files").select("id", { count: "exact", head: true }).eq("delivery_id", deliveryId).eq("status", "pending")
    : { count: 0 };

  return {
    ...r,
    total_bytes: Number(r.total_bytes),
    uploaded_count: files.length,
    pending_count: pendingCount ?? 0,
    pending_bytes: 0,
    all_bytes: Number(r.total_bytes),
    cover_url: cover ? signFile(cfg, cover).preview_url : null,
    favourites: (favs ?? []).length,
    unlinked_invoices: unlinked,
    ...selection,
    views: viewStats,
    comments: await commentsOf(supabase, deliveryId, viewer.isStaff),
    lock: { ...lock, unlocked: r.downloads_unlocked, canDownload },
    share_path: shareUrl,
    albums: await albumsOf(supabase, deliveryId),
    files: views,
  } as Delivery;
}

/** The guest view behind a share link. Never downloadable. */
export async function loadSharedGallery(
  admin: SupabaseClient,
  token: string,
  opts: { countView?: boolean } = {}
): Promise<{ delivery: Delivery; projectTitle: string; eventDate: string | null } | { needsPassword: true } | null> {
  const secret = shareSecret();
  const shareId = secret ? readShareToken(token, secret) : null;
  if (!shareId || !secret) return null;
  const cfg = r2Config();
  let { data: share, error: shareError } = await admin
    .from("delivery_shares")
    .select("delivery_id, revoked_at, passcode_hash, expires_at")
    .eq("id", shareId)
    .maybeSingle();
  if (shareError) {
    // Before migration 050: no passwords or end dates.
    ({ data: share } = await admin.from("delivery_shares").select("delivery_id, revoked_at").eq("id", shareId).maybeSingle());
  }
  if (!share || share.revoked_at || shareExpired(share.expires_at)) return null;
  if (share.passcode_hash && !unlockValid((await cookies()).get(unlockCookieName(shareId))?.value, shareId, share.passcode_hash, secret)) {
    return { needsPassword: true };
  }
  const { data: r } = await admin.from("deliveries").select(DELIVERY_COLS).eq("id", share.delivery_id).maybeSingle();
  if (!r || r.status !== "ready" || !r.is_visible_to_client || !r.expires_at || new Date(r.expires_at) <= new Date()) return null;
  const { data: project } = await admin.from("projects").select("title, start_date").eq("id", r.project_id).maybeSingle();
  // The service role sees hidden photos too, so leave them out here.
  const files = await allFiles(admin, { deliveryIds: [r.id], readyOnly: true, visibleOnly: true });
  if (opts.countView !== false) await recordView(r.id, "guest");
  // Guests see photos and video posters only; documents and archives stay in the portal.
  const visible = files.filter((f) => f.kind === "image" || f.kind === "video");
  const cover = coverOf(files, r.cover_file_id);
  return {
    projectTitle: project?.title ?? "",
    eventDate: project?.start_date ?? null,
    delivery: {
      ...r,
      total_bytes: Number(r.total_bytes),
      uploaded_count: visible.length,
      pending_count: 0,
      pending_bytes: 0,
      all_bytes: Number(r.total_bytes),
      cover_url: cover ? signFile(cfg, cover).preview_url : null,
      favourites: 0,
      lock: { issued: true, cleared: false, balance: 0, currency: "UGX", payInvoiceId: null, unlocked: false, canDownload: false },
      albums: await albumsOf(admin, r.id),
      ...(await extrasOf(admin, r.id)),
      files: visible.map((f) => signFile(cfg, f)),
    } as Delivery,
  };
}
