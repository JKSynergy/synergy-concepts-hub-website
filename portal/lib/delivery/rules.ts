// Rules for client deliveries (photo and video folders stored in R2).
// Pure and dependency-free so the same checks run in the browser, in server
// actions and in tests.

export const DELIVERY_RETENTION_DAYS = 30;
export const DELIVERY_ABANDONED_UPLOAD_DAYS = 7;
export const DELIVERY_MAX_FILES = 3000;
export const DELIVERY_MAX_FILE_BYTES = 20 * 1024 ** 3; // 20 GiB per file
export const DELIVERY_MAX_TOTAL_BYTES = 200 * 1024 ** 3; // 200 GiB per delivery
export const DELIVERY_PART_BYTES = 16 * 1024 * 1024; // multipart chunk size
export const DELIVERY_THUMB_MAX_BYTES = 2 * 1024 * 1024;
export const DELIVERY_TITLE_MAX = 180;
export const DELIVERY_PATH_MAX = 400;

export type DeliveryKind = "image" | "video" | "audio" | "document" | "archive";

const TYPES: Record<string, { mime: string; kind: DeliveryKind }> = {
  jpg: { mime: "image/jpeg", kind: "image" },
  jpeg: { mime: "image/jpeg", kind: "image" },
  png: { mime: "image/png", kind: "image" },
  webp: { mime: "image/webp", kind: "image" },
  gif: { mime: "image/gif", kind: "image" },
  heic: { mime: "image/heic", kind: "image" },
  tif: { mime: "image/tiff", kind: "image" },
  tiff: { mime: "image/tiff", kind: "image" },
  dng: { mime: "image/x-adobe-dng", kind: "image" },
  mp4: { mime: "video/mp4", kind: "video" },
  m4v: { mime: "video/x-m4v", kind: "video" },
  mov: { mime: "video/quicktime", kind: "video" },
  mxf: { mime: "application/mxf", kind: "video" },
  webm: { mime: "video/webm", kind: "video" },
  mp3: { mime: "audio/mpeg", kind: "audio" },
  wav: { mime: "audio/wav", kind: "audio" },
  m4a: { mime: "audio/mp4", kind: "audio" },
  pdf: { mime: "application/pdf", kind: "document" },
  txt: { mime: "text/plain", kind: "document" },
  zip: { mime: "application/zip", kind: "archive" },
};

/** Images the browser can turn into a preview thumbnail. */
const THUMBNAILABLE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export function extensionOf(name: string): string {
  const base = name.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

export function deliveryFileType(name: string): { contentType: string; kind: DeliveryKind } | null {
  const t = TYPES[extensionOf(name)];
  return t ? { contentType: t.mime, kind: t.kind } : null;
}

export function canThumbnail(contentType: string): boolean {
  return THUMBNAILABLE.has(contentType);
}

/** Files the uploader should skip silently (system files, hidden files). */
export function isJunkFile(relativePath: string): boolean {
  const parts = relativePath.split("/");
  const base = parts[parts.length - 1] ?? "";
  if (parts.some((p) => p.startsWith("."))) return true; // .DS_Store, ._*, .git, hidden folders
  return /^(thumbs\.db|desktop\.ini|icon\r)$/i.test(base);
}

/**
 * Normalise the path of a file inside the dropped folder. It is only ever used
 * as a display name and as the name inside a "Download all" zip, never as a
 * storage key (keys are random ids). Returns null if it is unusable.
 */
export function cleanRelativePath(input: string): string | null {
  if (typeof input !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const parts = input
    .replace(/\\/g, "/")
    .split("/")
    .map((p) => p.replace(/[\u0000-\u001f\u007f]/g, "").trim())
    .filter((p) => p && p !== ".");
  if (parts.length === 0 || parts.length > 12 || parts.some((p) => p === ".." || p.length > 200)) return null;
  const out = parts.join("/");
  return out.length <= DELIVERY_PATH_MAX ? out : null;
}

export function cleanDeliveryTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t && t.length <= DELIVERY_TITLE_MAX ? t : null;
}

export type DeliveryFileInput = { relativePath: string; size: number };
export type ValidatedDeliveryFile = { relativePath: string; size: number; contentType: string; kind: DeliveryKind };

/**
 * Check a whole folder before any upload starts. Returns the accepted files
 * and a readable list of problems (unsupported types, too large, duplicates).
 */
export function validateDeliveryFiles(files: DeliveryFileInput[]): {
  files: ValidatedDeliveryFile[];
  problems: string[];
  totalBytes: number;
} {
  const problems: string[] = [];
  const out: ValidatedDeliveryFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  if (!Array.isArray(files)) return { files: [], problems: ["No files were provided"], totalBytes: 0 };

  for (const f of files) {
    const path = f && cleanRelativePath(f.relativePath);
    if (!path) {
      problems.push("A file has an unusable name or folder path");
      continue;
    }
    if (isJunkFile(path)) continue;
    const type = deliveryFileType(path);
    if (!type) {
      problems.push(`${path}: this file type is not supported`);
      continue;
    }
    if (!Number.isSafeInteger(f.size) || f.size <= 0) {
      problems.push(`${path}: the file is empty`);
      continue;
    }
    if (f.size > DELIVERY_MAX_FILE_BYTES) {
      problems.push(`${path}: files must be 20 GB or smaller`);
      continue;
    }
    const k = path.toLowerCase();
    if (seen.has(k)) {
      problems.push(`${path}: appears twice`);
      continue;
    }
    seen.add(k);
    total += f.size;
    out.push({ relativePath: path, size: f.size, contentType: type.contentType, kind: type.kind });
  }
  if (out.length === 0 && problems.length === 0) problems.push("The folder has no files that can be delivered");
  if (out.length > DELIVERY_MAX_FILES) problems.push(`A delivery can hold up to ${DELIVERY_MAX_FILES} files`);
  if (total > DELIVERY_MAX_TOTAL_BYTES) problems.push("A delivery can hold up to 200 GB");
  return { files: out, problems, totalBytes: total };
}

export function partCount(size: number, partBytes = DELIVERY_PART_BYTES): number {
  return Math.max(1, Math.ceil(size / partBytes));
}

/** One PUT for small files, multipart for anything larger than one chunk. */
export function usesMultipart(size: number): boolean {
  return size > DELIVERY_PART_BYTES;
}

// Storage layout. Keys are built only from ids, never from file names.
export const deliveryPrefix = (projectId: string, deliveryId: string) => `d/${projectId}/${deliveryId}/`;
export const deliveryObjectKey = (projectId: string, deliveryId: string, fileId: string) =>
  `${deliveryPrefix(projectId, deliveryId)}f/${fileId}`;
export const deliveryThumbKey = (projectId: string, deliveryId: string, fileId: string) =>
  `${deliveryPrefix(projectId, deliveryId)}t/${fileId}.jpg`;
export const deliveryPreviewKey = (projectId: string, deliveryId: string, fileId: string) =>
  `${deliveryPrefix(projectId, deliveryId)}p/${fileId}.jpg`;
export const deliveryPreviewWmKey = (projectId: string, deliveryId: string, fileId: string) =>
  `${deliveryPrefix(projectId, deliveryId)}w/${fileId}.jpg`;
export const DELIVERY_PREVIEW_MAX_BYTES = 6 * 1024 * 1024;
export const DELIVERY_PREVIEW_EDGE = 2048;
export const DELIVERY_THUMB_EDGE = 640;

/** Videos the browser can usually decode to make a poster frame. */
export function canPoster(contentType: string): boolean {
  return contentType === "video/mp4" || contentType === "video/quicktime" || contentType === "video/webm" || contentType === "video/x-m4v";
}

export const deliveryManifestKey = (projectId: string, deliveryId: string) =>
  `${deliveryPrefix(projectId, deliveryId)}manifest.json`;

/** Content-Disposition for a download, with a safe ASCII fallback name. */
export function attachmentDisposition(fileName: string, inline = false): string {
  const base = (fileName.split("/").pop() || "file").slice(0, 200);
  const ascii = base.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}

/** Files per "Download all" zip; must match FILES_PER_ZIP in the Worker. */
/** The zip list for one selection ("all" or "a-<album id>"), written when a zip link is made. */
export const deliveryZipListKey = (projectId: string, deliveryId: string, selection: string) =>
  `${deliveryPrefix(projectId, deliveryId)}z/${selection}.json`;

export const DELIVERY_FILES_PER_ZIP = 900;
export const zipPartCount = (fileCount: number) => Math.max(1, Math.ceil(fileCount / DELIVERY_FILES_PER_ZIP));

/** A zip-safe file name for a delivery title. */
export function zipFileName(title: string): string {
  const t = title.replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return `${t || "Delivery"}.zip`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
