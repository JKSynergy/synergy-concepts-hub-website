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
  deleteKeys,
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
  deliveryZipListKey,
  DELIVERY_MAX_FILES,
  DELIVERY_MAX_TOTAL_BYTES,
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
import { sendEmail } from "@/lib/email/notify";
import { clientGalleryUrl, galleryReadyWhatsApp, moreTimeRequestEmail, projectClient, sendGalleryReady } from "@/lib/delivery/messages";
import { projectLock } from "@/lib/delivery/load";
import { SCH_BRAND } from "@/lib/pdf/invoice-doc";
import { readShareToken, shareSecret, shareToken } from "@/lib/delivery/share-token";
import { cookies } from "next/headers";
import {
  hashSharePassword,
  shareExpired,
  SHARE_PASSWORD_MAX,
  SHARE_PASSWORD_MIN,
  unlockCookieName,
  unlockToken,
  unlockValid,
  verifySharePassword,
} from "@/lib/delivery/share-password";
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

/** Staff + project access + a delivery that takes files (still uploading, or a finished gallery being added to), and the file if asked. */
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
  if (delivery.status !== "uploading" && delivery.status !== "ready") return { error: "This delivery is no longer accepting files" as const };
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

export type StartedFile = {
  id: string;
  relativePath: string;
  size: number;
  contentType: string;
  thumbnail: boolean;
  /** the path as chosen on the computer, when it is stored under another name (inside an album) */
  sourcePath?: string;
};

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

/** An empty gallery: staff create albums first, then upload into each one. */
export async function createGallery(projectId: string, title: string): Promise<Result<{ deliveryId: string }>> {
  const s = await requireStaff();
  if (!s.ok || !s.user) return { error: "Forbidden" };
  if (!isUuid(projectId) || !(await canAccessProject(s.supabase, projectId))) return { error: "Project not found" };
  if (!r2Config()) return { error: NOT_CONFIGURED };
  const clean = cleanDeliveryTitle(title);
  if (!clean) return { error: "Enter a title of 180 characters or fewer" };
  const deliveryId = randomUUID();
  const { error } = await createAdminClient().from("deliveries").insert({
    id: deliveryId,
    project_id: projectId,
    title: clean,
    status: "ready",
    ready_at: new Date().toISOString(),
    storage_prefix: deliveryPrefix(projectId, deliveryId),
    created_by: s.user.id,
  });
  if (error) return { error: "Could not create the gallery" };
  revalidateProject(projectId);
  return { deliveryId };
}

/** The album a file goes into when a folder is added without choosing one: its first subfolder, or the folder itself. */
function albumNameForPath(path: string, common: string): string | null {
  const rest = common && path.startsWith(common) ? path.slice(common.length) : path;
  const parts = rest.split("/");
  if (parts.length > 1) return parts[0].slice(0, 80);
  return common ? common.replace(/\/$/, "").split("/").pop()!.slice(0, 80) : null;
}

/**
 * Add files to an existing gallery, into one album (albumId) or, with
 * albumId = "auto", into albums named after the folders (matched by name,
 * created when missing). Files already uploaded under the same name are
 * skipped, and ones still pending are sent again.
 */
export async function addDeliveryFiles(
  deliveryId: string,
  input: { albumId: string | null | "auto"; files: { relativePath: string; size: number }[] }
): Promise<Result<{ files: StartedFile[]; skipped: number }>> {
  const ctx = await openDeliveryForUpload(deliveryId);
  if ("error" in ctx) return { error: ctx.error as string };
  const { admin, delivery } = ctx;
  if (delivery.status !== "ready") return { error: "Finish the first upload of this gallery before adding more" };
  const checked = validateDeliveryFiles(Array.isArray(input?.files) ? input.files : []);
  if (checked.problems.length && checked.files.length === 0) return { error: checked.problems.slice(0, 5).join("; ") };

  const { data: albumRows } = await admin.from("delivery_albums").select("id, name, position").eq("delivery_id", deliveryId);
  const albums = albumRows ?? [];
  const target = input?.albumId ?? null;
  let fixed: { id: string; name: string } | null = null;
  if (target !== null && target !== "auto") {
    if (!isUuid(target)) return { error: "Album not found" };
    fixed = albums.find((a) => a.id === target) ?? null;
    if (!fixed) return { error: "Album not found" };
  }

  // Where each file goes, and the name it is stored under (kept unique in the gallery).
  const common = commonFolder(checked.files.map((f) => f.relativePath));
  const planned: { relativePath: string; sourcePath: string; size: number; contentType: string; kind: string; album: string | null }[] = [];
  for (const f of checked.files) {
    if (fixed) {
      // Files land under the album's name, so names never clash between albums and the zip mirrors the albums.
      const rest = common && f.relativePath.startsWith(common) ? f.relativePath.slice(common.length) : f.relativePath;
      planned.push({ ...f, sourcePath: f.relativePath, relativePath: `${fixed.name}/${rest}`.slice(0, 400), album: fixed.name });
    } else if (target === "auto") {
      planned.push({ ...f, sourcePath: f.relativePath, album: albumNameForPath(f.relativePath, common) });
    } else {
      planned.push({ ...f, sourcePath: f.relativePath, album: null });
    }
  }

  // Create the albums that do not exist yet (Films when they hold only videos).
  const byName = new Map(albums.map((a) => [a.name.toLowerCase(), a.id]));
  let position = albums.reduce((m, a) => Math.max(m, a.position), -1) + 1;
  for (const name of [...new Set(planned.map((p) => p.album).filter((n): n is string => !!n))]) {
    if (byName.has(name.toLowerCase())) continue;
    const onlyVideo = planned.filter((p) => p.album === name).every((p) => p.kind === "video");
    const { data: made } = await admin
      .from("delivery_albums")
      .insert({ delivery_id: deliveryId, name, position: position++, section: onlyVideo ? "films" : "photos" })
      .select("id")
      .single();
    if (!made) return { error: `Could not create the album "${name}"` };
    byName.set(name.toLowerCase(), made.id);
  }

  // Files already in the gallery under the same name.
  const existing = new Map<string, { id: string; size: number; status: string; content_type: string }>();
  for (let from = 0; ; from += 1000) {
    const { data } = await admin
      .from("delivery_files")
      .select("id, relative_path, size_bytes, status, content_type")
      .eq("delivery_id", deliveryId)
      .order("relative_path")
      .range(from, from + 999);
    if (!data || data.length === 0) break;
    for (const r of data) existing.set(r.relative_path.toLowerCase(), { id: r.id, size: Number(r.size_bytes), status: r.status, content_type: r.content_type });
    if (data.length < 1000) break;
  }

  const out: StartedFile[] = [];
  const rows: Record<string, unknown>[] = [];
  let skipped = 0;
  let addBytes = 0;
  for (const p of planned) {
    const albumId = p.album ? byName.get(p.album.toLowerCase()) ?? null : null;
    const same = existing.get(p.relativePath.toLowerCase());
    if (same) {
      if (same.status === "ready" || same.size !== p.size || same.content_type !== p.contentType) {
        skipped++;
        continue;
      }
      out.push({ id: same.id, relativePath: p.relativePath, sourcePath: p.sourcePath, size: p.size, contentType: p.contentType, thumbnail: canThumbnail(p.contentType) });
      continue;
    }
    const id = randomUUID();
    addBytes += p.size;
    rows.push({
      id,
      delivery_id: deliveryId,
      project_id: delivery.project_id,
      relative_path: p.relativePath,
      size_bytes: p.size,
      content_type: p.contentType,
      kind: p.kind,
      album_id: albumId,
      object_key: deliveryObjectKey(delivery.project_id, deliveryId, id),
    });
    out.push({ id, relativePath: p.relativePath, sourcePath: p.sourcePath, size: p.size, contentType: p.contentType, thumbnail: canThumbnail(p.contentType) });
  }
  const { data: totals } = await admin.from("deliveries").select("file_count, total_bytes").eq("id", deliveryId).single();
  if ((totals?.file_count ?? 0) + rows.length > DELIVERY_MAX_FILES) return { error: `A gallery holds up to ${DELIVERY_MAX_FILES.toLocaleString()} files` };
  if (Number(totals?.total_bytes ?? 0) + addBytes > DELIVERY_MAX_TOTAL_BYTES) return { error: "A gallery holds up to 200 GB" };
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin.from("delivery_files").insert(rows.slice(i, i + 500));
    if (error) return { error: "Could not record the files" };
  }
  if (out.length === 0) return { error: skipped ? "These files are already in the gallery" : "No files to upload" };
  revalidateProject(delivery.project_id, deliveryId);
  return { files: out, skipped };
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

/** Close the delivery (or a batch added to a gallery) once every file is in. Optionally publish it straight away. */
export async function finishDelivery(
  deliveryId: string,
  input: { publish: boolean }
): Promise<Result<{ published: boolean } & PublishNotice>> {
  const ctx = await openDeliveryForUpload(deliveryId);
  if ("error" in ctx) return { error: ctx.error as string };
  const { cfg, admin, delivery, s } = ctx;

  // A gallery being added to stays open: files not sent yet wait for "Continue upload".
  const adding = delivery.status === "ready";
  if (!adding) {
    const { count: pending } = await admin
      .from("delivery_files")
      .select("id", { count: "exact", head: true })
      .eq("delivery_id", deliveryId)
      .eq("status", "pending");
    if ((pending ?? 0) > 0) return { error: `${pending} file(s) have not finished uploading` };
  }

  const files: { id: string; relative_path: string; size_bytes: number; crc32: number }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await admin
      .from("delivery_files")
      .select("id, relative_path, size_bytes, crc32")
      .eq("status", "ready")
      .eq("delivery_id", deliveryId)
      .order("relative_path")
      .range(from, from + 999);
    if (!data || data.length === 0) break;
    files.push(...data.map((f) => ({ ...f, size_bytes: Number(f.size_bytes), crc32: Number(f.crc32) })));
    if (data.length < 1000) break;
  }
  if (files.length === 0 && delivery.status === "uploading") return { error: "This delivery has no files" };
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
  if (!adding && groups.size > 1) {
    const { count: existing } = await admin.from("delivery_albums").select("id", { count: "exact", head: true }).eq("delivery_id", deliveryId);
    if (!existing) {
      let position = 0;
      const { data: kinds } = await admin.from("delivery_files").select("id, kind").eq("delivery_id", deliveryId).limit(5000);
      const isVideo = new Set((kinds ?? []).filter((k) => k.kind === "video").map((k) => k.id));
      for (const [name, ids] of groups) {
        const section = ids.every((id) => isVideo.has(id)) ? "films" : "photos";
        const { data: album } = await admin.from("delivery_albums").insert({ delivery_id: deliveryId, name, position: position++, section }).select("id").single();
        if (!album) continue;
        for (let i = 0; i < ids.length; i += 500) {
          await admin.from("delivery_files").update({ album_id: album.id }).eq("delivery_id", deliveryId).in("id", ids.slice(i, i + 500));
        }
      }
    }
  }

  const { data: closed } = adding
    ? await admin.from("deliveries").update({ file_count: files.length, total_bytes: totalBytes }).eq("id", deliveryId).eq("status", "ready").select("id, is_visible_to_client")
    : await admin
        .from("deliveries")
        .update({ status: "ready", ready_at: new Date().toISOString(), file_count: files.length, total_bytes: totalBytes })
        .eq("id", deliveryId)
        .eq("status", "uploading")
        .select("id, is_visible_to_client");
  if (!closed || closed.length === 0) return { error: "Could not finish this delivery" };

  let published = false;
  if (input?.publish === true && !closed[0].is_visible_to_client) {
    const { data, error } = await s.supabase.rpc("set_delivery_visibility", {
      p_delivery_id: deliveryId,
      p_project_id: delivery.project_id,
      p_visible: true,
    });
    published = !error && (data as { changed?: boolean } | null)?.changed === true;
  }
  let notice: PublishNotice = {};
  if (published) notice = await notifyOnPublish(deliveryId);
  revalidateProject(delivery.project_id, deliveryId);
  return { published, ...notice };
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
  const notice = visible ? await notifyOnPublish(deliveryId) : {};
  revalidateProject(projectId);
  return notice;
}

/** What happened to the "Your gallery is ready" message when publishing. */
export type PublishNotice = { emailed?: "sent" | "skipped" | "failed" | "no_email" | "already"; whatsapp?: string | null };

/** Email the client the first time a gallery is published (never twice). Never blocks publishing. */
async function notifyOnPublish(deliveryId: string): Promise<PublishNotice> {
  try {
    const admin = createAdminClient();
    const { data: d, error } = await admin
      .from("deliveries")
      .select("id, project_id, title, expires_at, downloads_unlocked, client_notified_at")
      .eq("id", deliveryId)
      .maybeSingle();
    if (error || !d) return {}; // before migration 048
    if (d.client_notified_at) return { emailed: "already" };
    const lock = await projectLock(admin, d.project_id);
    const res = await sendGalleryReady(admin, d, !(lock.cleared || d.downloads_unlocked));
    return { emailed: res.outcome.status, whatsapp: res.whatsapp };
  } catch {
    return {};
  }
}

/** Staff: send the "Your gallery is ready" email again, and get the WhatsApp message. */
export async function notifyDeliveryClient(deliveryId: string): Promise<Result<PublishNotice>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const { data: d, error } = await ctx.admin
    .from("deliveries")
    .select("id, project_id, title, status, is_visible_to_client, expires_at, downloads_unlocked")
    .eq("id", deliveryId)
    .maybeSingle();
  if (error || !d) return { error: "Could not load the gallery (has migration 048 been run?)" };
  if (d.status !== "ready" || !d.is_visible_to_client) return { error: "Publish the gallery first" };
  const lock = await projectLock(ctx.admin, d.project_id);
  const res = await sendGalleryReady(ctx.admin, d, !(lock.cleared || d.downloads_unlocked));
  revalidateProject(d.project_id, deliveryId);
  return { emailed: res.outcome.status, whatsapp: res.whatsapp };
}

/** Staff: the ready-written WhatsApp message for the client (no email sent). */
export async function galleryWhatsAppLink(deliveryId: string): Promise<Result<{ url: string | null }>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const { data: d } = await ctx.admin.from("deliveries").select("id, project_id, title").eq("id", deliveryId).maybeSingle();
  if (!d) return { error: "Delivery not found" };
  const client = await projectClient(ctx.admin, d.project_id);
  return { url: client ? galleryReadyWhatsApp({ phone: client.phone, name: client.full_name, title: d.title, url: clientGalleryUrl(d.project_id, d.id) }) : null };
}

export async function extendDelivery(projectId: string, deliveryId: string, days: number): Promise<Result> {
  const s = await requireStaff();
  if (!s.ok) return { error: "Forbidden" };
  if (!isUuid(projectId) || !isUuid(deliveryId) || !Number.isInteger(days) || days < 1 || days > 90) return { error: "Invalid request" };
  const { data, error } = await s.supabase.rpc("extend_delivery", { p_delivery_id: deliveryId, p_project_id: projectId, p_days: days });
  if (error) return { error: "Could not extend this delivery" };
  if ((data as { reason?: string } | null)?.reason) return { error: "Delivery not found or not finished" };
  // A new closing date: the reminders start over, and any request for more time is answered.
  try {
    await createAdminClient()
      .from("deliveries")
      .update({ expiry_notice_7_at: null, expiry_notice_1_at: null, more_time_requested_at: null })
      .eq("id", deliveryId);
  } catch {
    /* before migration 048 */
  }
  revalidateProject(projectId, deliveryId);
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

/** First time the client downloads anything from a delivery (for staff). Best effort. */
async function noteClientDownload(role: string | null | undefined, deliveryId: string) {
  if (role !== "client") return;
  try {
    await createAdminClient().from("deliveries").update({ client_downloaded_at: new Date().toISOString() }).eq("id", deliveryId).is("client_downloaded_at", null);
  } catch {
    /* before migration 047 the column does not exist */
  }
}

/** web: the 2048 px copy (good for WhatsApp and Instagram) instead of the original. */
export async function getDeliveryFileLink(fileId: string, opts: { inline?: boolean; size?: "full" | "web" } = {}): Promise<Result<{ url: string }>> {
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
    .select("id, delivery_id, project_id, relative_path, object_key, preview_key, status")
    .eq("id", fileId)
    .maybeSingle();
  if (!f || f.status !== "ready") return { error: "File not found" };
  if (f.object_key !== deliveryObjectKey(f.project_id, f.delivery_id, f.id)) return { error: "File not found" };
  if (!(await downloadsAllowed(supabase, f.delivery_id))) return { error: LOCKED };

  let key = f.object_key;
  let name = f.relative_path;
  if (opts.size === "web") {
    if (!f.preview_key || f.preview_key !== deliveryPreviewKey(f.project_id, f.delivery_id, f.id)) return { error: "No web-size copy of this file" };
    key = f.preview_key;
    name = f.relative_path.replace(/\.[^./]+$/, "") + " (web).jpg";
  }
  const url = presignUrl(cfg, "GET", key, {
    expiresIn: DOWNLOAD_LINK_SECONDS,
    query: { "response-content-disposition": attachmentDisposition(name, opts.inline === true) },
  });
  if (!opts.inline) await noteClientDownload(role, f.delivery_id);
  return { url };
}

/** Zip links for everything in a delivery, one album (albumId), or (staff) the client's selection ("selection"). */
export async function getDeliveryZipLink(deliveryId: string, albumId?: string | null): Promise<Result<{ urls: string[] }>> {
  const wantsSelection = albumId === "selection";
  if (wantsSelection) albumId = null;
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId) || (albumId != null && !isUuid(albumId))) return { error: "Delivery not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  const cfg = r2Config();
  if (!cfg) return { error: NOT_CONFIGURED };
  const base = (process.env.DELIVERY_ZIP_URL ?? "").replace(/\/+$/, "");
  const secret = process.env.DELIVERY_ZIP_SECRET ?? "";
  if (!base || secret.length < 32) return { error: "Download all is not set up yet" };
  try {
    if (new URL(base).protocol !== "https:") throw new Error("not https");
  } catch {
    return { error: "Download all is not set up correctly (check DELIVERY_ZIP_URL)" };
  }

  const { data: d } = await supabase.from("deliveries").select("id, project_id, title, status").eq("id", deliveryId).maybeSingle();
  if (!d || d.status !== "ready") return { error: "Delivery not found" };
  if (!(await downloadsAllowed(supabase, d.id))) return { error: LOCKED };

  // The list of files to zip is written now, from the caller's own view of the
  // delivery (row-level security), so it always matches what they can see.
  let albumName: string | null = null;
  let only: Set<string> | null = null;
  if (wantsSelection) {
    if (!isOperationalStaff(role)) return { error: "Delivery not found" };
    const { data: favs } = await supabase.from("delivery_favourites").select("file_id").eq("delivery_id", deliveryId).limit(5000);
    only = new Set((favs ?? []).map((f) => f.file_id));
    if (only.size === 0) return { error: "The client has not chosen any photos yet" };
    albumName = "Client selection";
  }
  if (albumId) {
    const { data: album } = await supabase.from("delivery_albums").select("id, name").eq("id", albumId).eq("delivery_id", deliveryId).maybeSingle();
    if (!album) return { error: "Album not found" };
    albumName = album.name;
  }
  const files: { id: string; relative_path: string; size_bytes: number | string; crc32: number | string }[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    let q = supabase.from("delivery_files").select("id, relative_path, size_bytes, crc32").eq("delivery_id", deliveryId).eq("status", "ready");
    if (albumId) q = q.eq("album_id", albumId);
    const { data } = await q.order("relative_path").range(from, from + 999);
    if (!data || data.length === 0) break;
    files.push(...(only ? data.filter((f) => only!.has(f.id)) : data));
    if (data.length < 1000) break;
  }
  if (files.length === 0) return { error: "There is nothing to download here yet" };
  const selection = wantsSelection ? "sel" : albumId ? `a-${albumId}` : "all";
  const manifest = {
    v: 1,
    delivery_id: deliveryId,
    project_id: d.project_id,
    zip_name: zipFileName(albumName ? `${d.title} - ${albumName}` : d.title),
    files: files.map((f) => ({
      key: deliveryObjectKey(d.project_id, deliveryId, f.id),
      name: f.relative_path,
      size: Number(f.size_bytes),
      crc32: Number(f.crc32),
    })),
  };
  try {
    await putObject(cfg, deliveryZipListKey(d.project_id, deliveryId, selection), JSON.stringify(manifest), "application/json");
  } catch {
    return { error: "Could not prepare the download. Please try again." };
  }
  // Very large selections are zipped in parts (Cloudflare limits how many
  // files one Worker request may read).
  const token = createZipToken(d.project_id, d.id, secret, Date.now(), selection);
  const parts = zipPartCount(files.length);
  await noteClientDownload(role, deliveryId);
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
  if (res.error) {
    // The database refuses hearts over the selection limit, or after it was sent.
    const { data: d } = await supabase.from("deliveries").select("selection_limit, selection_submitted_at").eq("id", deliveryId).maybeSingle();
    if (d?.selection_submitted_at) return { error: "Your selection has been sent. Contact us if you need to change it." };
    if (d?.selection_limit) return { error: `You can choose up to ${d.selection_limit} photos. Remove one to add another.` };
    return { error: "Could not save your favourite" };
  }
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

export type AlbumSection = "photos" | "films";
const isSection = (v: unknown): v is AlbumSection => v === "photos" || v === "films";

export async function createAlbum(deliveryId: string, name: string, section: AlbumSection = "photos"): Promise<Result<{ id: string }>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const clean = cleanAlbumName(name);
  if (!clean) return { error: "Album names are 1 to 80 characters" };
  if (!isSection(section)) return { error: "Choose Photos or Films" };
  const { data: last } = await ctx.admin.from("delivery_albums").select("position").eq("delivery_id", deliveryId).order("position", { ascending: false }).limit(1).maybeSingle();
  const { data, error } = await ctx.admin
    .from("delivery_albums")
    .insert({ delivery_id: deliveryId, name: clean, position: (last?.position ?? -1) + 1, section })
    .select("id")
    .single();
  if (error || !data) return { error: error?.code === "23505" ? "An album with that name already exists" : "Could not create the album" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return { id: data.id };
}

export async function renameAlbum(deliveryId: string, albumId: string, name: string, section?: AlbumSection): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const clean = cleanAlbumName(name);
  if (!clean || !isUuid(albumId)) return { error: "Album names are 1 to 80 characters" };
  if (section !== undefined && !isSection(section)) return { error: "Choose Photos or Films" };
  const { data, error } = await ctx.admin
    .from("delivery_albums")
    .update(section ? { name: clean, section } : { name: clean })
    .eq("id", albumId)
    .eq("delivery_id", deliveryId)
    .select("id");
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

// ── Staff: gallery name and album covers ────────────────────────────────────

/** Rename the gallery itself (the title clients see). */
export async function renameDelivery(deliveryId: string, title: string): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const clean = cleanDeliveryTitle(title);
  if (!clean) return { error: "Enter a title of 180 characters or fewer" };
  const { data, error } = await ctx.admin.from("deliveries").update({ title: clean }).eq("id", deliveryId).select("id");
  if (error || !data?.length) return { error: "Could not rename the gallery" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

/** The photo shown at the top when someone opens this album. */
export async function setAlbumCover(deliveryId: string, albumId: string, fileId: string): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!isUuid(albumId) || !isUuid(fileId)) return { error: "Invalid request" };
  const { data: file } = await ctx.admin
    .from("delivery_files")
    .select("id, status, thumb_key")
    .eq("id", fileId)
    .eq("delivery_id", deliveryId)
    .maybeSingle();
  if (!file || file.status !== "ready" || !file.thumb_key) return { error: "Choose a photo from this gallery" };
  const { data, error } = await ctx.admin
    .from("delivery_albums")
    .update({ cover_file_id: fileId })
    .eq("id", albumId)
    .eq("delivery_id", deliveryId)
    .select("id");
  if (error) return { error: "Could not set the album cover (has migration 046 been run?)" };
  if (!data?.length) return { error: "Album not found" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

// ── Album selection (proofing) ──────────────────────────────────────────────

const cleanLabel = (v: unknown) => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return t.length >= 1 && t.length <= 80 ? t : null;
};
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Staff: ask the client to choose up to `limit` photos (for example 60 for the printed album), or switch it off (null). */
export async function setDeliverySelection(deliveryId: string, limit: number | null, label?: string): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 3000)) return { error: "Choose a number from 1 to 3,000" };
  const name = limit === null ? null : cleanLabel(label) ?? "album";
  const { error } = await ctx.admin
    .from("deliveries")
    .update({ selection_limit: limit, selection_label: name, ...(limit === null ? { selection_submitted_at: null } : {}) })
    .eq("id", deliveryId);
  if (error) return { error: "Could not save (has migration 047 been run?)" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

/** Staff: let the client change a selection they already sent. */
export async function reopenDeliverySelection(deliveryId: string): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.admin.from("deliveries").update({ selection_submitted_at: null }).eq("id", deliveryId);
  if (error) return { error: "Could not reopen the selection" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

/** Client: send their chosen photos to the studio. Freezes the choice until staff reopen it. */
export async function submitDeliverySelection(deliveryId: string): Promise<Result<{ count: number; emailed: boolean }>> {
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId)) return { error: "Delivery not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  // The client's own session proves they can see this delivery.
  const { data: d } = await supabase
    .from("deliveries")
    .select("id, project_id, title, status, selection_limit, selection_label, selection_submitted_at")
    .eq("id", deliveryId)
    .maybeSingle();
  if (!d || d.status !== "ready") return { error: "Delivery not found" };
  if (!d.selection_limit) return { error: "There is no selection to send for this gallery" };
  if (d.selection_submitted_at) return { error: "Your selection has already been sent" };
  const { data: favs } = await supabase.from("delivery_favourites").select("file_id").eq("delivery_id", deliveryId).eq("user_id", user.id);
  const ids = (favs ?? []).map((f) => f.file_id);
  if (ids.length === 0) return { error: "Choose your photos first: tap the heart on each one" };

  const admin = createAdminClient();
  const { data: done } = await admin
    .from("deliveries")
    .update({ selection_submitted_at: new Date().toISOString() })
    .eq("id", deliveryId)
    .is("selection_submitted_at", null)
    .select("id");
  if (!done?.length) return { error: "Your selection has already been sent" };

  // Tell the studio, with the file names (best effort; the selection is saved either way).
  const { data: files } = await admin.from("delivery_files").select("relative_path").in("id", ids).order("relative_path");
  const { data: who } = await admin.from("profiles").select("full_name, email").eq("id", user.id).maybeSingle();
  const names = (files ?? []).map((f) => f.relative_path.split("/").pop()!.replace(/\.[^.]+$/, ""));
  const link = `${getPortalBaseUrl()}/admin/projects/${d.project_id}/gallery/${d.id}`;
  const mail = await sendEmail({
    to: SCH_BRAND.email,
    subject: `${who?.full_name || who?.email || "A client"} sent ${ids.length} photos for the ${d.selection_label ?? "album"} (${d.title})`,
    html: `<p><b>${esc(who?.full_name || who?.email || "The client")}</b> chose <b>${ids.length} of ${d.selection_limit}</b> photos for the ${esc(d.selection_label ?? "album")} from <b>${esc(d.title)}</b>.</p>
<p>File names:</p><p style="font-family:monospace">${esc(names.join(", "))}</p>
<p><a href="${link}">Open the gallery</a> to download the selection.</p>`,
  });
  revalidateProject(d.project_id, deliveryId);
  return { count: ids.length, emailed: mail.status === "sent" };
}

// ── Client: ask for more time ───────────────────────────────────────────────

export async function requestMoreTime(deliveryId: string): Promise<Result> {
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId)) return { error: "Delivery not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  // The client's own session proves they can see this delivery.
  const { data: d } = await supabase.from("deliveries").select("id, project_id, title, status, expires_at").eq("id", deliveryId).maybeSingle();
  if (!d || d.status !== "ready") return { error: "Delivery not found" };
  const admin = createAdminClient();
  const { data: done, error } = await admin
    .from("deliveries")
    .update({ more_time_requested_at: new Date().toISOString() })
    .eq("id", deliveryId)
    .is("more_time_requested_at", null)
    .select("id");
  if (error) return { error: "Could not send your request. Please contact us." };
  if (!done?.length) return { error: "You have already asked. We'll be in touch." };
  const { data: who } = await admin.from("profiles").select("full_name, email").eq("id", user.id).maybeSingle();
  await sendEmail({
    to: SCH_BRAND.email,
    ...moreTimeRequestEmail({
      client: who?.full_name || who?.email || "A client",
      title: d.title,
      expiresAt: d.expires_at,
      adminUrl: `${getPortalBaseUrl()}/admin/projects/${d.project_id}/gallery/${d.id}`,
    }),
  });
  revalidateProject(d.project_id, deliveryId);
  return {};
}

// ── Staff: hide, order and delete photos; album templates ───────────────────

const idList = (ids: unknown, max = 3000): string[] | null =>
  Array.isArray(ids) && ids.length > 0 && ids.length <= max && ids.every(isUuid) ? [...new Set(ids as string[])] : null;

/** Hide photos from the client and share links (or show them again). Nothing is deleted. */
export async function setFilesHidden(deliveryId: string, fileIds: string[], hidden: boolean): Promise<Result<{ changed: number }>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const ids = idList(fileIds);
  if (!ids) return { error: "Choose some photos first" };
  let changed = 0;
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await ctx.admin
      .from("delivery_files")
      .update({ hidden: hidden === true })
      .eq("delivery_id", deliveryId)
      .in("id", ids.slice(i, i + 500))
      .select("id");
    if (error) return { error: "Could not update the photos (has migration 049 been run?)" };
    changed += data?.length ?? 0;
  }
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return { changed };
}

/** Save the order of photos (first to last), as staff arranged them within an album. */
export async function setFileOrder(deliveryId: string, orderedIds: string[]): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const ids = idList(orderedIds);
  if (!ids || ids.length !== orderedIds.length) return { error: "Nothing to arrange" };
  for (let i = 0; i < ids.length; i += 25) {
    const results = await Promise.all(
      ids.slice(i, i + 25).map((id, j) => ctx.admin.from("delivery_files").update({ position: i + j }).eq("delivery_id", deliveryId).eq("id", id))
    );
    if (results.some((r) => r.error)) return { error: "Could not save the order (has migration 049 been run?)" };
  }
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

/** Administrators: remove photos from a gallery for good (audited), and their files from storage. */
export async function deleteDeliveryFiles(deliveryId: string, fileIds: string[]): Promise<Result<{ deleted: number }>> {
  const s = await requireStaff();
  if (!s.ok || !s.isAdmin) return { error: "Only administrators can delete photos. You can hide them instead." };
  const ids = idList(fileIds);
  if (!isUuid(deliveryId) || !ids) return { error: "Choose some photos first" };
  const { data, error } = await s.supabase.rpc("delete_delivery_files", { p_delivery_id: deliveryId, p_file_ids: ids });
  if (error) return { error: "Could not delete the photos (has migration 049 been run?)" };
  const r = data as { changed?: boolean; deleted?: number; keys?: string[] } | null;
  if (!r?.changed) return { error: "Those photos were not found in this gallery" };
  const cfg = r2Config();
  const { data: d } = await createAdminClient().from("deliveries").select("project_id").eq("id", deliveryId).maybeSingle();
  // Only keys inside this delivery's folder are ever removed.
  const prefix = d ? deliveryPrefix(d.project_id, deliveryId) : null;
  const keys = (r.keys ?? []).filter((k) => prefix && k.startsWith(prefix));
  if (cfg && keys.length) await deleteKeys(cfg, keys).catch(() => undefined);
  if (d) revalidateProject(d.project_id, deliveryId);
  return { deleted: r.deleted ?? 0 };
}

/** Create albums that do not exist yet (by name), for templates and for copying from another gallery. */
export async function addAlbums(deliveryId: string, list: { name: string; section: AlbumSection }[]): Promise<Result<{ added: number }>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!Array.isArray(list) || list.length === 0 || list.length > 40) return { error: "No albums to add" };
  const { data: existing } = await ctx.admin.from("delivery_albums").select("name, position").eq("delivery_id", deliveryId);
  const have = new Set((existing ?? []).map((a) => a.name.toLowerCase()));
  let position = (existing ?? []).reduce((m, a) => Math.max(m, a.position), -1) + 1;
  let added = 0;
  for (const item of list) {
    const name = cleanAlbumName(item?.name);
    if (!name || have.has(name.toLowerCase()) || !isSection(item?.section)) continue;
    const { error } = await ctx.admin.from("delivery_albums").insert({ delivery_id: deliveryId, name, section: item.section, position: position++ });
    if (error) return { error: `Could not create "${name}"` };
    have.add(name.toLowerCase());
    added++;
  }
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return { added };
}

/** Recent galleries that have albums, so staff can reuse their album list. */
export async function listAlbumSources(deliveryId: string): Promise<Result<{ sources: { id: string; title: string; albums: { name: string; section: AlbumSection }[] }[] }>> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const { data: albums } = await ctx.admin
    .from("delivery_albums")
    .select("delivery_id, name, section, position")
    .neq("delivery_id", deliveryId)
    .order("created_at", { ascending: false })
    .limit(400);
  const byDelivery = new Map<string, { name: string; section: AlbumSection; position: number }[]>();
  for (const a of albums ?? []) {
    const list = byDelivery.get(a.delivery_id) ?? [];
    list.push({ name: a.name, section: a.section === "films" ? "films" : "photos", position: a.position });
    byDelivery.set(a.delivery_id, list);
  }
  const ids = [...byDelivery.keys()].slice(0, 15);
  if (ids.length === 0) return { sources: [] };
  const { data: rows } = await ctx.admin.from("deliveries").select("id, title, status").in("id", ids).neq("status", "deleted");
  return {
    sources: (rows ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      albums: byDelivery.get(r.id)!.sort((a, b) => a.position - b.position).map(({ name, section }) => ({ name, section })),
    })),
  };
}

// ── Share link options: password and end date ───────────────────────────────

export type ShareInfo = { url: string; protected: boolean; expiresAt: string | null };

async function shareInfo(admin: ReturnType<typeof createAdminClient>, deliveryId: string, url: string): Promise<ShareInfo> {
  const { data } = await admin.from("delivery_shares").select("passcode_hash, expires_at").eq("delivery_id", deliveryId).is("revoked_at", null).maybeSingle();
  return { url, protected: !!data?.passcode_hash, expiresAt: data?.expires_at ?? null };
}

/** The share link with its options (password set? end date). Owner client or staff. */
export async function getShareDetails(deliveryId: string): Promise<Result<ShareInfo>> {
  const link = await getShareLink(deliveryId);
  if (link.error || !link.url) return { error: link.error ?? "Could not create a share link" };
  try {
    return await shareInfo(createAdminClient(), deliveryId, link.url);
  } catch {
    return { url: link.url, protected: false, expiresAt: null }; // before migration 050
  }
}

/**
 * Set or remove the password (password: string to set, null to remove,
 * undefined to keep) and the end date (YYYY-MM-DD, or null for none) of the
 * gallery's share link. Owner client or staff.
 */
export async function setShareOptions(
  deliveryId: string,
  opts: { password?: string | null; expiresOn?: string | null }
): Promise<Result<ShareInfo>> {
  const link = await getShareLink(deliveryId); // proves access and makes sure a link exists
  if (link.error || !link.url) return { error: link.error ?? "Could not create a share link" };
  const update: Record<string, unknown> = {};
  if (opts.password !== undefined) {
    if (opts.password === null || opts.password === "") update.passcode_hash = null;
    else {
      const p = String(opts.password);
      if (p.length < SHARE_PASSWORD_MIN || p.length > SHARE_PASSWORD_MAX) return { error: `Passwords are ${SHARE_PASSWORD_MIN} to ${SHARE_PASSWORD_MAX} characters` };
      update.passcode_hash = hashSharePassword(p);
    }
  }
  if (opts.expiresOn !== undefined) {
    if (opts.expiresOn === null || opts.expiresOn === "") update.expires_at = null;
    else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.expiresOn)) return { error: "Choose a valid date" };
      // The link works through the whole chosen day in Kampala.
      const end = new Date(`${opts.expiresOn}T23:59:59+03:00`);
      if (Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) return { error: "Choose a date in the future" };
      update.expires_at = end.toISOString();
    }
  }
  const admin = createAdminClient();
  if (Object.keys(update).length) {
    const { error } = await admin.from("delivery_shares").update(update).eq("delivery_id", deliveryId).is("revoked_at", null);
    if (error) return { error: "Could not save (has migration 050 been run?)" };
  }
  return shareInfo(admin, deliveryId, link.url);
}

/** A share link behind a token, if it still works (not stopped, not past its end date). Service role. */
async function liveShare(token: string) {
  const secret = shareSecret();
  const shareId = secret ? readShareToken(token, secret) : null;
  if (!secret || !shareId) return null;
  const admin = createAdminClient();
  const { data: share, error } = await admin.from("delivery_shares").select("id, delivery_id, revoked_at, passcode_hash, expires_at").eq("id", shareId).maybeSingle();
  if (error || !share || share.revoked_at || shareExpired(share.expires_at)) return null;
  return { admin, secret, share };
}

/** A guest typed the share link's password: remember this browser for 30 days. */
export async function unlockShare(token: string, password: string): Promise<Result> {
  const live = typeof token === "string" && token.length < 200 ? await liveShare(token) : null;
  if (!live) return { error: "This link has stopped working. Ask for a new one." };
  const { share, secret } = live;
  if (!share.passcode_hash) return {};
  if (!verifySharePassword(String(password ?? ""), share.passcode_hash)) {
    await new Promise((r) => setTimeout(r, 600)); // slows guessing
    return { error: "That password is not right" };
  }
  (await cookies()).set(unlockCookieName(share.id), unlockToken(share.id, share.passcode_hash, secret), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: `/g/${token}`,
    maxAge: 60 * 60 * 24 * 30,
  });
  return {};
}

/** Whether this browser may see a password-protected link (always true without a password). */
async function shareUnlocked(shareId: string, passwordHash: string | null, secret: string): Promise<boolean> {
  if (!passwordHash) return true;
  return unlockValid((await cookies()).get(unlockCookieName(shareId))?.value, shareId, passwordHash, secret);
}

/** A guest's web-size download (2048 px copy), when staff allowed guest downloads on this gallery. */
export async function getGuestFileLink(token: string, fileId: string): Promise<Result<{ url: string }>> {
  const live = typeof token === "string" && token.length < 200 && isUuid(fileId) ? await liveShare(token) : null;
  if (!live) return { error: "This link has stopped working" };
  const { admin, share, secret } = live;
  if (!(await shareUnlocked(share.id, share.passcode_hash, secret))) return { error: "Enter the password first" };
  const cfg = r2Config();
  if (!cfg) return { error: NOT_CONFIGURED };
  const { data: d } = await admin
    .from("deliveries")
    .select("id, project_id, status, is_visible_to_client, expires_at, guest_downloads")
    .eq("id", share.delivery_id)
    .maybeSingle();
  if (!d || d.status !== "ready" || !d.is_visible_to_client || !d.expires_at || new Date(d.expires_at) <= new Date()) return { error: "This gallery has closed" };
  if (!d.guest_downloads) return { error: "Downloads are not available on this link" };
  const { data: f } = await admin
    .from("delivery_files")
    .select("id, delivery_id, project_id, relative_path, kind, preview_key, status, hidden")
    .eq("id", fileId)
    .eq("delivery_id", d.id)
    .maybeSingle();
  if (!f || f.status !== "ready" || f.hidden || f.kind !== "image") return { error: "Photo not found" };
  if (!f.preview_key || f.preview_key !== deliveryPreviewKey(f.project_id, f.delivery_id, f.id)) return { error: "Photo not found" };
  const name = f.relative_path.replace(/\.[^./]+$/, "") + " (web).jpg";
  return { url: presignUrl(cfg, "GET", f.preview_key, { expiresIn: DOWNLOAD_LINK_SECONDS, query: { "response-content-disposition": attachmentDisposition(name, false) } }) };
}

// ── Staff: guest downloads, cover layout ────────────────────────────────────

export async function setGuestDownloads(deliveryId: string, on: boolean): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  const { error } = await ctx.admin.from("deliveries").update({ guest_downloads: on === true }).eq("id", deliveryId);
  if (error) return { error: "Could not save (has migration 050 been run?)" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

export async function setCoverStyle(deliveryId: string, style: "full" | "split" | "title"): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!["full", "split", "title"].includes(style)) return { error: "Choose a cover layout" };
  const { error } = await ctx.admin.from("deliveries").update({ cover_style: style }).eq("id", deliveryId);
  if (error) return { error: "Could not save (has migration 050 been run?)" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}

// ── Comments on photos ──────────────────────────────────────────────────────

/** Client: leave a note on a photo for the studio. */
export async function addPhotoComment(deliveryId: string, fileId: string, body: string): Promise<Result<{ id: string; created_at: string }>> {
  const { supabase, user, role } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(deliveryId) || !isUuid(fileId)) return { error: "Photo not found" };
  if (!(await clientAllowed(user.id, role))) return { error: "Access to this service is currently suspended" };
  // eslint-disable-next-line no-control-regex
  const text = typeof body === "string" ? body.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
  if (!text || text.length > 1000) return { error: "Comments are 1 to 1,000 characters" };
  const { data, error } = await supabase
    .from("delivery_comments")
    .insert({ delivery_id: deliveryId, file_id: fileId, user_id: user.id, body: text })
    .select("id, created_at")
    .single();
  if (error || !data) return { error: "Could not save your comment" };
  const { data: d } = await supabase.from("deliveries").select("project_id").eq("id", deliveryId).maybeSingle();
  if (d) revalidateProject(d.project_id, deliveryId);
  return data;
}

/** Client: remove their own comment while the studio has not dealt with it. */
export async function deletePhotoComment(deliveryId: string, commentId: string): Promise<Result> {
  const { supabase, user } = await session();
  if (!user) return { error: "Unauthorized" };
  if (!isUuid(commentId)) return { error: "Comment not found" };
  const { data, error } = await supabase.from("delivery_comments").delete().eq("id", commentId).eq("user_id", user.id).is("resolved_at", null).select("id");
  if (error || !data?.length) return { error: "This comment can no longer be removed" };
  if (isUuid(deliveryId)) {
    const { data: d } = await supabase.from("deliveries").select("project_id").eq("id", deliveryId).maybeSingle();
    if (d) revalidateProject(d.project_id, deliveryId);
  }
  return {};
}

/** Staff: mark a client's comment done (or open again). */
export async function resolvePhotoComment(deliveryId: string, commentId: string, done: boolean): Promise<Result> {
  const ctx = await staffDelivery(deliveryId);
  if ("error" in ctx) return { error: ctx.error };
  if (!isUuid(commentId)) return { error: "Comment not found" };
  const { data, error } = await ctx.admin
    .from("delivery_comments")
    .update({ resolved_at: done ? new Date().toISOString() : null })
    .eq("id", commentId)
    .eq("delivery_id", deliveryId)
    .select("id");
  if (error || !data?.length) return { error: "Comment not found" };
  revalidateProject(ctx.delivery.project_id, deliveryId);
  return {};
}
