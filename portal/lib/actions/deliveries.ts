"use server";

// Client deliveries: whole folders of photos and videos, uploaded by staff
// straight from the browser to a private Cloudflare R2 bucket.
//
// The app server never carries file data. It checks who is asking, records
// every file before upload, hands out short-lived presigned URLs, and checks
// each object in R2 (size and type) before marking it ready. Clients read
// through row-level security and receive 10-minute download links.

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/security/access";
import { isAdmin as isAdminRole, isClient, isOperationalStaff } from "@/lib/security/roles";
import { checkApplicationAccess } from "@/lib/actions/application-suspension";
import {
  completeMultipartUpload,
  createMultipartUpload,
  deleteObject,
  headObject,
  listParts,
  presignUrl,
  putObject,
  r2Config,
  type R2Config,
} from "@/lib/delivery/r2";
import {
  attachmentDisposition,
  canPoster,
  canThumbnail,
  cleanDeliveryTitle,
  deliveryPreviewKey,
  DELIVERY_PREVIEW_MAX_BYTES,
  deliveryManifestKey,
  deliveryObjectKey,
  deliveryPrefix,
  deliveryThumbKey,
  DELIVERY_PART_BYTES,
  DELIVERY_THUMB_MAX_BYTES,
  partCount,
  usesMultipart,
  validateDeliveryFiles,
  zipFileName,
  zipPartCount,
} from "@/lib/delivery/rules";
import { createZipToken } from "@/lib/delivery/zip-token";
import { purgeDeliveryStorage } from "@/lib/delivery/purge";
import { getPortalBaseUrl } from "@/lib/portal-url";
import { shareSecret, shareToken } from "@/lib/delivery/share-token";
import { commonFolder, setOf } from "@/lib/delivery/gallery";

type Result<T = object> = Partial<T> & { error?: string };

const UPLOAD_LINK_SECONDS = 6 * 60 * 60; // slow connections: a part may wait in the queue
const DOWNLOAD_LINK_SECONDS = 10 * 60;
const NOT_CONFIGURED = "Delivery storage is not set up yet. Add the R2 settings to the portal.";

async function session() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase, user: null, role: null as string | null };
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = profile && !profile.archived_at ? (profile.role as string) : null;
  return { supabase, user, role };
}

async function requireStaff() {
  const s = await session();
  return { ...s, ok: !!s.user && isOperationalStaff(s.role), isAdmin: isAdminRole(s.role) };
}

async function canAccessProject(supabase: Awaited<ReturnType<typeof createClient>>, projectId: string) {
  const { data, error } = await supabase.from("projects").select("id").eq("id", projectId).maybeSingle();
  return !error && data?.id === projectId;
}

function revalidateProject(projectId: string, deliveryId?: string) {
  revalidatePath(`/admin/projects/${projectId}`);
  revalidatePath(`/client/projects/${projectId}`);
  if (deliveryId) {
    revalidatePath(`/admin/projects/${projectId}/gallery/${deliveryId}`);
    revalidatePath(`/client/projects/${projectId}/gallery/${deliveryId}`);
  }
}

type FileRow = {
  id: string;
  delivery_id: string;
  project_id: string;
  relative_path: string;
  size_bytes: number;
  content_type: string;
  kind: string;
  object_key: string;
  thumb_key: string | null;
  upload_id: string | null;
  status: string;
};

/** Staff + project access + an open (uploading) delivery, and the file if asked. */
async function openDeliveryForUpload(deliveryId: string, fileId?: string) {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" as const };
  if (!isUuid(deliveryId) || (fileId !== undefined && !isUuid(fileId))) return { error: "Not found" as const };
  const cfg = r2Config();
  if (!cfg) return { error: NOT_CONFIGURED };
  const admin = createAdminClient();
  const { data: delivery } = await admin
    .from("deliveries")
    .select("id, project_id, title, status, storage_prefix")
    .eq("id", deliveryId)
    .maybeSingle();
  if (!delivery || !(await canAccessProject(s.supabase, delivery.project_id))) return { error: "Delivery not found" as const };
  if (delivery.status !== "uploading") return { error: "This delivery is no longer accepting files" as const };
  let file: FileRow | null = null;
  if (fileId) {
    const { data } = await admin.from("delivery_files").select("*").eq("id", fileId).eq("delivery_id", deliveryId).maybeSingle();
    if (!data) return { error: "File not found" as const };
    file = { ...data, size_bytes: Number(data.size_bytes) } as FileRow;
    // Keys are derived from ids; refuse any row that does not match.
    if (file.object_key !== deliveryObjectKey(delivery.project_id, deliveryId, file.id)) return { error: "File not found" as const };
  }
  return { s, cfg, admin, delivery, file };
}

// ── Staff: create and upload ────────────────────────────────────────────────

export type StartedFile = { id: string; relativePath: string; size: number; contentType: string; thumbnail: boolean };

export async function startDelivery(
  projectId: string,
  input: { title: string; files: { relativePath: string; size: number }[] }
): Promise<Result<{ deliveryId: string; files: StartedFile[] }>> {
  const s = await requireStaff();
  if (!s.ok || !s.user) return { error: "Forbidden" };
  if (!isUuid(projectId) || !(await canAccessProject(s.supabase, projectId))) return { error: "Project not found" };
  if (!r2Config()) return { error: NOT_CONFIGURED };
  const title = cleanDeliveryTitle(input?.title);
  if (!title) return { error: "Enter a title of 180 characters or fewer" };

  const checked = validateDeliveryFiles(Array.isArray(input?.files) ? input.files : []);
  if (checked.problems.length) return { error: checked.problems.slice(0, 5).join("; ") };

  const deliveryId = randomUUID();
  const admin = createAdminClient();
  const { error } = await admin.from("deliveries").insert({
    id: deliveryId,
    project_id: projectId,
    title,
    storage_prefix: deliveryPrefix(projectId, deliveryId),
    created_by: s.user.id,
  });
  if (error) return { error: "Could not create the delivery" };

  const rows = checked.files.map((f) => {
    const id = randomUUID();
    return {
      id,
      delivery_id: deliveryId,
      project_id: projectId,
      relative_path: f.relativePath,
      size_bytes: f.size,
      content_type: f.contentType,
      kind: f.kind,
      object_key: deliveryObjectKey(projectId, deliveryId, id),
    };
  });
  for (let i = 0; i < rows.length; i += 500) {
    const { error: fe } = await admin.from("delivery_files").insert(rows.slice(i, i + 500));
    if (fe) {
      await admin.from("deliveries").delete().eq("id", deliveryId);
      return { error: "Could not record the files for this delivery" };
    }
  }

  revalidateProject(projectId);
  return {
    deliveryId,
    files: rows.map((r) => ({
      id: r.id,
      relativePath: r.relative_path,
      size: r.size_bytes,
      contentType: r.content_type,
      thumbnail: canThumbnail(r.content_type),
    })),
  };
}

/** Files still to upload, so staff can continue an interrupted delivery. */
export async function resumeDelivery(deliveryId: string): Promise<Result<{ title: string; files: StartedFile[] }>> {
  const ctx = await openDeliveryForUpload(deliveryId);
  if ("error" in ctx) return { error: ctx.error as string };
  const { data } = await ctx.admin
    .from("delivery_files")
    .select("id, relative_path, size_bytes, content_type, status")
    .eq("delivery_id", deliveryId)
    .eq("status", "pending")
    .order("relative_path")
    .limit(5000);
  return {
    title: ctx.delivery.title,
    files: (data ?? []).map((f) => ({
      id: f.id,
      relativePath: f.relative_path,
      size: Number(f.size_bytes),
      contentType: f.content_type,
      thumbnail: canThumbnail(f.content_type),
    })),
  };
}

type DerivativeUrls = { thumbUrl: string | null; previewUrl: string | null };

export type PreparedFile =
  | ({ mode: "single"; url: string; contentType: string } & DerivativeUrls)
  | ({
      mode: "multipart";
      partSize: number;
      parts: { partNumber: number; url: string }[];
      doneBytes: number;
      contentType: string;
    } & DerivativeUrls);

export async function prepareDeliveryFile(deliveryId: string, fileId: string): Promise<Result<{ prepared: PreparedFile }>> {
  const ctx = await openDeliveryForUpload(deliveryId, fileId);
  if ("error" in ctx) return { error: ctx.error as string };
  const { cfg, admin, delivery } = ctx;
  const file = ctx.file!;
  if (file.status === "ready") return { error: "Already uploaded" };

  const jpegPut = (key: string) =>
    presignUrl(cfg, "PUT", key, { expiresIn: UPLOAD_LINK_SECONDS, signedHeaders: { "content-type": "image/jpeg" } });
  const isPhoto = canThumbnail(file.content_type);
  const derivatives: DerivativeUrls = {
    thumbUrl: isPhoto || canPoster(file.content_type) ? jpegPut(deliveryThumbKey(delivery.project_id, deliveryId, file.id)) : null,
    previewUrl: isPhoto ? jpegPut(deliveryPreviewKey(delivery.project_id, deliveryId, file.id)) : null,
  };

  if (!usesMultipart(file.size_bytes)) {
    return {
      prepared: {
        mode: "single",
        contentType: file.content_type,
        ...derivatives,
        // Content-Type is part of the signature, so the browser cannot store
        // the object as anything other than the approved type.
        url: presignUrl(cfg, "PUT", file.object_key, {
          expiresIn: UPLOAD_LINK_SECONDS,
          signedHeaders: { "content-type": file.content_type },
        }),
      },
    };
  }

  // Multipart: reuse an open upload so an interrupted file continues where it stopped.
  let uploadId = file.upload_id;
  let done = uploadId ? await listParts(cfg, file.object_key, uploadId).catch(() => null) : null;
  if (!uploadId || done === null) {
    uploadId = await createMultipartUpload(cfg, file.object_key, file.content_type);
    const { data: claimed } = await admin
      .from("delivery_files")
      .update({ upload_id: uploadId })
      .eq("id", file.id)
      .eq("status", "pending")
      .select("id");
    if (!claimed || claimed.length === 0) return { error: "Could not start this upload" };
    done = [];
  }

  const total = partCount(file.size_bytes);
  const finished = new Set(
    done
      .filter((p) => {
        const expected = p.partNumber < total ? DELIVERY_PART_BYTES : file.size_bytes - DELIVERY_PART_BYTES * (total - 1);
        return p.size === expected;
      })
      .map((p) => p.partNumber)
  );
  const parts: { partNumber: number; url: string }[] = [];
  let doneBytes = 0;
  for (let n = 1; n <= total; n++) {
    if (finished.has(n)) {
      doneBytes += n < total ? DELIVERY_PART_BYTES : file.size_bytes - DELIVERY_PART_BYTES * (total - 1);
      continue;
    }
    parts.push({
      partNumber: n,
      url: presignUrl(cfg, "PUT", file.object_key, {
        expiresIn: UPLOAD_LINK_SECONDS,
        query: { partNumber: String(n), uploadId },
      }),
    });
  }
  return {
    prepared: { mode: "multipart", partSize: DELIVERY_PART_BYTES, parts, doneBytes, contentType: file.content_type, ...derivatives },
  };
}

async function checkJpeg(cfg: R2Config, key: string, maxBytes: number): Promise<boolean> {
  const head = await headObject(cfg, key).catch(() => null);
  if (!head) return false;
  if (head.size > 0 && head.size <= maxBytes && head.contentType === "image/jpeg") return true;
  await deleteObject(cfg, key).catch(() => undefined);
  return false;
}

export async function completeDeliveryFile(
  deliveryId: string,
  fileId: string,
  input: { crc32: number; thumbnail: boolean; preview?: boolean; width?: number | null; height?: number | null }
): Promise<Result<{ done: true }>> {
  const ctx = await openDeliveryForUpload(deliveryId, fileId);
  if ("error" in ctx) return { error: ctx.error as string };
  const { cfg, admin, delivery } = ctx;
  const file = ctx.file!;
  if (file.status === "ready") return { done: true };
  const crc = input?.crc32;
  if (!Number.isSafeInteger(crc) || crc < 0 || crc > 0xffffffff) return { error: "Missing file checksum" };

  if (usesMultipart(file.size_bytes)) {
    if (!file.upload_id) return { error: "Upload was not started" };
    const head = await headObject(cfg, file.object_key);
    if (!head) {
      const parts = await listParts(cfg, file.object_key, file.upload_id);
      if (!parts) return { error: "Upload expired. Please upload this file again." };
      const total = partCount(file.size_bytes);
      const sum = parts.reduce((a, p) => a + p.size, 0);
      const contiguous = parts.length === total && parts.every((p, i) => p.partNumber === i + 1);
      if (!contiguous || sum !== file.size_bytes) return { error: "Some parts of this file are missing" };
      await completeMultipartUpload(cfg, file.object_key, file.upload_id, parts);
    }
  }

  const head = await headObject(cfg, file.object_key);
  if (!head) return { error: "Uploaded file was not found" };
  if (head.size !== file.size_bytes || head.contentType !== file.content_type) {
    await deleteObject(cfg, file.object_key).catch(() => undefined);
    await admin.from("delivery_files").update({ upload_id: null }).eq("id", file.id);
    return { error: "The uploaded file does not match what was prepared. Please upload it again." };
  }

  const isPhoto = canThumbnail(file.content_type);
  const thumbKey = deliveryThumbKey(delivery.project_id, deliveryId, file.id);
  const previewKey = deliveryPreviewKey(delivery.project_id, deliveryId, file.id);
  const [hasThumb, hasPreview] = await Promise.all([
    input?.thumbnail === true && (isPhoto || canPoster(file.content_type)) ? checkJpeg(cfg, thumbKey, DELIVERY_THUMB_MAX_BYTES) : false,
    input?.preview === true && isPhoto ? checkJpeg(cfg, previewKey, DELIVERY_PREVIEW_MAX_BYTES) : false,
  ]);
  const dim = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 100000 ? (v as number) : null);

  const { error } = await admin
    .from("delivery_files")
    .update({
      status: "ready",
      completed_at: new Date().toISOString(),
      upload_id: null,
      thumb_key: hasThumb ? thumbKey : null,
      preview_key: hasPreview ? previewKey : null,
      width: dim(input?.width),
      height: dim(input?.height),
      crc32: crc,
    })
    .eq("id", file.id);
  if (error) return { error: "Could not record the uploaded file" };
  return { done: true };
}

/** Close the delivery once every file is in. Optionally publish it straight away. */
export async function finishDelivery(
  deliveryId: string,
  input: { publish: boolean }
): Promise<Result<{ published: boolean }>> {
  const ctx = await openDeliveryForUpload(deliveryId);
  if ("error" in ctx) return { error: ctx.error as string };
  const { cfg, admin, delivery, s } = ctx;

  const { count: pending } = await admin
    .from("delivery_files")
    .select("id", { count: "exact", head: true })
    .eq("delivery_id", deliveryId)
    .eq("status", "pending");
  if ((pending ?? 0) > 0) return { error: `${pending} file(s) have not finished uploading` };

  const files: { id: string; relative_path: string; size_bytes: number; crc32: number }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await admin
      .from("delivery_files")
      .select("id, relative_path, size_bytes, crc32")
      .eq("delivery_id", deliveryId)
      .order("relative_path")
      .range(from, from + 999);
    if (!data || data.length === 0) break;
    files.push(...data.map((f) => ({ ...f, size_bytes: Number(f.size_bytes), crc32: Number(f.crc32) })));
    if (data.length < 1000) break;
  }
  if (files.length === 0) return { error: "This delivery has no files" };
  const totalBytes = files.reduce((a, f) => a + f.size_bytes, 0);

  // The manifest is what the "Download all" Worker zips. It holds only keys
  // derived from ids and the display names.
  const manifest = {
    v: 1,
    delivery_id: deliveryId,
    project_id: delivery.project_id,
    zip_name: zipFileName(delivery.title),
    files: files.map((f) => ({
      key: deliveryObjectKey(delivery.project_id, deliveryId, f.id),
      name: f.relative_path,
      size: f.size_bytes,
      crc32: f.crc32,
    })),
  };
  await putObject(cfg, deliveryManifestKey(delivery.project_id, deliveryId), JSON.stringify(manifest), "application/json");

  // Subfolders become albums (staff can rename, reorder or regroup them later).
  const common = commonFolder(files.map((f) => f.relative_path));
  const groups = new Map<string, string[]>();
  for (const f of files) {
    const name = setOf(f.relative_path, common).slice(0, 80);
    groups.set(name, [...(groups.get(name) ?? []), f.id]);
  }
  if (groups.size > 1) {
    const { count: existing } = await admin.from("delivery_albums").select("id", { count: "exact", head: true }).eq("delivery_id", deliveryId);
    if (!existing) {
      let position = 0;
      for (const [name, ids] of groups) {
        const { data: album } = await admin.from("delivery_albums").insert({ delivery_id: deliveryId, name, position: position++ }).select("id").single();
        if (!album) continue;
        for (let i = 0; i < ids.length; i += 500) {
          await admin.from("delivery_files").update({ album_id: album.id }).eq("delivery_id", deliveryId).in("id", ids.slice(i, i + 500));
        }
      }
    }
  }

  const { data: closed } = await admin
    .from("deliveries")
    .update({ status: "ready", ready_at: new Date().toISOString(), file_count: files.length, total_bytes: totalBytes })
    .eq("id", deliveryId)
    .eq("status", "uploading")
    .select("id");
  if (!closed || closed.length === 0) return { error: "Could not finish this delivery" };

  let published = false;
  if (input?.publish === true) {
    const { data, error } = await s.supabase.rpc("set_delivery_visibility", {
      p_delivery_id: deliveryId,
      p_project_id: delivery.project_id,
      p_visible: true,
    });
    published = !error && (data as { changed?: boolean } | null)?.changed === true;
  }
  revalidateProject(delivery.project_id);
  return { published };
}

// ── Staff: publish, extend, delete ──────────────────────────────────────────

export async function setDeliveryVisibility(projectId: string, deliveryId: string, visible: boolean): Promise<Result> {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" };
  if (!isUuid(projectId) || !isUuid(deliveryId) || typeof visible !== "boolean") return { error: "Invalid request" };
  const { data, error } = await s.supabase.rpc("set_delivery_visibility", {
    p_delivery_id: deliveryId,
    p_project_id: projectId,
    p_visible: visible,
  });
  if (error) return { error: "Could not change who can see this delivery" };
  const reason = (data as { reason?: string } | null)?.reason;
  if (reason === "not_found") return { error: "Delivery not found" };
  if (reason === "not_ready") return { error: "Finish uploading before publishing" };
  revalidateProject(projectId);
  return {};
}

export async function extendDelivery(projectId: string, deliveryId: string, days: number): Promise<Result> {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" };
  if (!isUuid(projectId) || !isUuid(deliveryId) || !Number.isInteger(days) || days < 1 || days > 90) return { error: "Invalid request" };
  const { data, error } = await s.supabase.rpc("extend_delivery", { p_delivery_id: deliveryId, p_project_id: projectId, p_days: days });
  if (error) return { error: "Could not extend this delivery" };
  if ((data as { reason?: string } | null)?.reason) return { error: "Delivery not found or not finished" };
  revalidateProject(projectId);
  return {};
}

export async function deleteDelivery(projectId: string, deliveryId: string): Promise<Result> {
  const s = await requireStaff();
  if (!s.ok || !s.isAdmin) return { error: "Only administrators can delete deliveries" };
  if (!isUuid(projectId) || !isUuid(deliveryId)) return { error: "Invalid request" };
  const { data, error } = await s.supabase.rpc("mark_delivery_deleted", { p_delivery_id: deliveryId, p_project_id: projectId });
  if (error) return { error: "Could not delete this delivery" };
  if ((data as { reason?: string } | null)?.reason === "not_found") return { error: "Delivery not found" };

  // Remove the files now; if storage is unreachable the daily cleanup retries.
  const cfg = r2Config();
  if (cfg) {
    const admin = createAdminClient();
    const { data: row } = await admin.from("deliveries").select("id, project_id, status, storage_prefix").eq("id", deliveryId).maybeSingle();
    if (row) await purgeDeliveryStorage(admin, cfg, row).catch(() => undefined);
  }
  revalidateProject(projectId);
  return {};
}

// ── Staff and clients: downloads ────────────────────────────────────────────

const LOCKED = "Downloads open once the balance on this project is paid.";

/** Decided by the database: staff always; the owning client once invoices are cleared or staff unlocked it. */
async function downloadsAllowed(supabase: Awaited<ReturnType<typeof createClient>>, deliveryId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("delivery_downloads_allowed", { p_delivery_id: deliveryId });
  return !error && data === true;
}

async function clientAllowed(userId: string, role: string | null): Promise<boolean> {
  if (!isClient(role)) return true;
  const access = await checkApplicationAccess(userId);
  return access.ok;
}

export async function getDeliveryFileLink(fileId: string, opts: { inline?: boolean } = {}): Promise<Result<{ url: string }>> {
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(fileId)) return { error: "File not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  const cfg = r2Config();
  if (!cfg) return { error: NOT_CONFIGURED };

  // Row-level security returns the row only to staff, or to the owning client
  // while the delivery is published and unexpired.
  const { data: f } = await supabase
    .from("delivery_files")
    .select("id, delivery_id, project_id, relative_path, object_key, status")
    .eq("id", fileId)
    .maybeSingle();
  if (!f || f.status !== "ready") return { error: "File not found" };
  if (f.object_key !== deliveryObjectKey(f.project_id, f.delivery_id, f.id)) return { error: "File not found" };
  if (!(await downloadsAllowed(supabase, f.delivery_id))) return { error: LOCKED };

  const url = presignUrl(cfg, "GET", f.object_key, {
    expiresIn: DOWNLOAD_LINK_SECONDS,
    query: { "response-content-disposition": attachmentDisposition(f.relative_path, opts.inline === true) },
  });
  return { url };
}

export async function getDeliveryZipLink(deliveryId: string): Promise<Result<{ urls: string[] }>> {
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId)) return { error: "Delivery not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  const base = (process.env.DELIVERY_ZIP_URL ?? "").replace(/\/+$/, "");
  const secret = process.env.DELIVERY_ZIP_SECRET ?? "";
  if (!base || secret.length < 32) return { error: "Download all is not set up yet" };
  try {
    if (new URL(base).protocol !== "https:") throw new Error("not https");
  } catch {
    return { error: "Download all is not set up correctly (check DELIVERY_ZIP_URL)" };
  }

  const { data: d } = await supabase.from("deliveries").select("id, project_id, status, file_count").eq("id", deliveryId).maybeSingle();
  if (!d || d.status !== "ready") return { error: "Delivery not found" };
  if (!(await downloadsAllowed(supabase, d.id))) return { error: LOCKED };
  // Very large deliveries are zipped in parts (Cloudflare limits how many
  // files one Worker request may read).
  const token = createZipToken(d.project_id, d.id, secret);
  const parts = zipPartCount(d.file_count);
  return { urls: Array.from({ length: parts }, (_, i) => `${base}/zip/${token}/${i + 1}`) };
}

// ── Staff: download access and cover ────────────────────────────────────────

export async function setDeliveryDownloads(projectId: string, deliveryId: string, unlocked: boolean): Promise<Result> {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" };
  if (!isUuid(projectId) || !isUuid(deliveryId) || typeof unlocked !== "boolean") return { error: "Invalid request" };
  const { data, error } = await s.supabase.rpc("set_delivery_downloads", { p_delivery_id: deliveryId, p_project_id: projectId, p_unlocked: unlocked });
  if (error) return { error: "Could not change download access" };
  if ((data as { reason?: string } | null)?.reason === "not_found") return { error: "Delivery not found" };
  revalidateProject(projectId);
  return {};
}

export async function setDeliveryCover(projectId: string, deliveryId: string, fileId: string): Promise<Result> {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" };
  if (!isUuid(projectId) || !isUuid(deliveryId) || !isUuid(fileId)) return { error: "Invalid request" };
  const { data, error } = await s.supabase.rpc("set_delivery_cover", { p_delivery_id: deliveryId, p_project_id: projectId, p_file_id: fileId });
  if (error || (data as { reason?: string } | null)?.reason) return { error: "Could not set the cover" };
  revalidateProject(projectId);
  return {};
}

// ── Clients: favourites and share links ─────────────────────────────────────

export async function setFavourite(deliveryId: string, fileId: string, on: boolean): Promise<Result> {
  const { supabase, user } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId) || !isUuid(fileId) || typeof on !== "boolean") return { error: "Invalid request" };
  // Row-level security allows only the signed-in client, on deliveries they can see.
  const res = on
    ? await supabase.from("delivery_favourites").upsert({ user_id: user.id, file_id: fileId, delivery_id: deliveryId }, { onConflict: "user_id,file_id", ignoreDuplicates: true })
    : await supabase.from("delivery_favourites").delete().eq("user_id", user.id).eq("file_id", fileId);
  if (res.error) return { error: "Could not save your favourite" };
  return {};
}

const shareUrl = (token: string) => `${getPortalBaseUrl()}/g/${token}`;

/** The view-only link for a delivery, creating one if needed. Owner client or staff. */
export async function getShareLink(deliveryId: string): Promise<Result<{ url: string }>> {
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId)) return { error: "Delivery not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  const secret = shareSecret();
  if (!secret) return { error: "Sharing is not set up yet" };
  const { data: d } = await supabase.from("deliveries").select("id, status, is_visible_to_client").eq("id", deliveryId).maybeSingle();
  if (!d || d.status !== "ready" || !d.is_visible_to_client) return { error: "Publish this delivery before sharing it" };
  const admin = createAdminClient();
  const active = () => admin.from("delivery_shares").select("id").eq("delivery_id", deliveryId).is("revoked_at", null).maybeSingle();
  const { data: existing } = await active();
  if (existing?.id) return { url: shareUrl(shareToken(existing.id, secret)) };
  const { data: created, error } = await admin.from("delivery_shares").insert({ delivery_id: deliveryId, created_by: user.id }).select("id").single();
  if (error || !created) {
    const { data: again } = await active(); // created at the same moment by another tab
    return again?.id ? { url: shareUrl(shareToken(again.id, secret)) } : { error: "Could not create a share link" };
  }
  return { url: shareUrl(shareToken(created.id, secret)) };
}

/** Stop the current link working and issue a new one. */
export async function resetShareLink(deliveryId: string): Promise<Result<{ url: string }>> {
  const { supabase, user } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId)) return { error: "Delivery not found" };
  const { data: d } = await supabase.from("deliveries").select("id").eq("id", deliveryId).maybeSingle();
  if (!d) return { error: "Delivery not found" };
  const admin = createAdminClient();
  await admin.from("delivery_shares").update({ revoked_at: new Date().toISOString() }).eq("delivery_id", deliveryId).is("revoked_at", null);
  return getShareLink(deliveryId);
}

// ── Staff: albums ───────────────────────────────────────────────────────────

const cleanAlbumName = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t && t.length <= 80 ? t : null;
};

/** Staff, with access to the delivery's project, on a delivery that still exists. */
async function staffDelivery(deliveryId: string) {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" as const };
  if (!isUuid(deliveryId)) return { error: "Delivery not found" as const };
  const admin = createAdminClient();
  const { data: delivery } = await admin.from("deliveries").select("id, project_id, status").eq("id", deliveryId).maybeSingle();
  if (!delivery || delivery.status === "deleted" || delivery.status === "expired" || !(await canAccessProject(s.supabase, delivery.project_id))) {
    return { error: "Delivery not found" as const };
  }
  return { admin, delivery };
}

export async function createAlbum(deliveryId: string, name: string): Promise<Result<{ id: string }>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const clean = cleanAlbumName(name);
  if (!clean) return { error: "Album names are 1 to 80 characters" };
  const { data: last } = await ctx.admin.from("delivery_albums").select("position").eq("delivery_id", deliveryId).order("position", { ascending: false }).limit(1).maybeSingle();
  const { data, error } = await ctx.admin
    .from("delivery_albums")
    .insert({ delivery_id: deliveryId, name: clean, position: (last?.position ?? -1) + 1 })
    .select("id")
    .single();
  if (error || !data) return { error: error?.code === "23505" ? "An album with that name already exists" : "Could not create the album" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return { id: data.id };
}

export async function renameAlbum(deliveryId: string, albumId: string, name: string): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const clean = cleanAlbumName(name);
  if (!clean || !isUuid(albumId)) return { error: "Album names are 1 to 80 characters" };
  const { data, error } = await ctx.admin.from("delivery_albums").update({ name: clean }).eq("id", albumId).eq("delivery_id", deliveryId).select("id");
  if (error) return { error: error.code === "23505" ? "An album with that name already exists" : "Could not rename the album" };
  if (!data?.length) return { error: "Album not found" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

/** Deleting an album keeps its photos; they just leave the album. */
export async function deleteAlbum(deliveryId: string, albumId: string): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!isUuid(albumId)) return { error: "Album not found" };
  const { error } = await ctx.admin.from("delivery_albums").delete().eq("id", albumId).eq("delivery_id", deliveryId);
  if (error) return { error: "Could not delete the album" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

export async function moveAlbum(deliveryId: string, albumId: string, direction: -1 | 1): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!isUuid(albumId) || (direction !== -1 && direction !== 1)) return { error: "Invalid request" };
  const { data: albums } = await ctx.admin.from("delivery_albums").select("id, position").eq("delivery_id", deliveryId).order("position").order("created_at");
  const list = albums ?? [];
  const i = list.findIndex((a) => a.id === albumId);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= list.length) return {};
  [list[i], list[j]] = [list[j], list[i]];
  for (let k = 0; k < list.length; k++) {
    await ctx.admin.from("delivery_albums").update({ position: k }).eq("id", list[k].id).eq("delivery_id", deliveryId);
  }
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

/** Put photos into an album (or take them out with albumId = null). */
export async function moveFilesToAlbum(deliveryId: string, fileIds: string[], albumId: string | null): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!Array.isArray(fileIds) || fileIds.length === 0 || fileIds.length > 5000 || !fileIds.every(isUuid)) return { error: "Choose some photos first" };
  if (albumId !== null) {
    if (!isUuid(albumId)) return { error: "Album not found" };
    const { data: album } = await ctx.admin.from("delivery_albums").select("id").eq("id", albumId).eq("delivery_id", deliveryId).maybeSingle();
    if (!album) return { error: "Album not found" };
  }
  for (let i = 0; i < fileIds.length; i += 500) {
    const { error } = await ctx.admin.from("delivery_files").update({ album_id: albumId }).eq("delivery_id", deliveryId).in("id", fileIds.slice(i, i + 500));
    if (error) return { error: "Could not move the photos" };
  }
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}
