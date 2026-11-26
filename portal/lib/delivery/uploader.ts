// Browser-side folder upload engine for client deliveries.
// Files go straight to R2 with presigned URLs; big files are sent in 16 MB
// parts so a dropped connection only costs the part in flight. Each request is
// retried with back-off before a file is marked failed, and failed files can
// be retried later without re-sending the parts that already arrived.

import type { PreparedFile, StartedFile } from "@/lib/actions/deliveries";
import { crc32OfBlob } from "@/lib/delivery/crc32";

export type PickedFile = { file: File; relativePath: string };

// ── Reading a dropped or chosen folder ─────────────────────────────────────

type FsEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (ok: (f: File) => void, fail: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, fail: (e: unknown) => void) => void };
};

async function walk(entry: FsEntry, out: PickedFile[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, fail) => entry.file!(ok, fail));
    out.push({ file, relativePath: entry.fullPath.replace(/^\/+/, "") || file.name });
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries returns results in batches (about 100 at a time in Chrome).
    for (;;) {
      const batch = await new Promise<FsEntry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (batch.length === 0) break;
      for (const e of batch) await walk(e, out);
    }
  }
}

export async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const entries: FsEntry[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) {
    for (const f of Array.from(dt.files ?? [])) out.push({ file: f, relativePath: f.name });
    return out;
  }
  for (const e of entries) await walk(e, out);
  return out;
}

export function filesFromInput(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).map((f) => ({
    file: f,
    relativePath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
  }));
}

/** The common top folder of a selection, used as the default title. */
export function topFolderName(files: PickedFile[]): string {
  const first = files[0]?.relativePath.split("/") ?? [];
  if (first.length < 2) return "";
  const top = first[0];
  return files.every((f) => f.relativePath.startsWith(`${top}/`)) ? top : "";
}

// ── Thumbnails, previews and watermarks ────────────────────────────────────
// Made in the uploader's browser so the server never processes images:
//   thumb      640 px, for the grid
//   preview    2048 px, clean (shown once the project's invoices are cleared)
//   previewWm  2048 px, watermarked (shown until then)
// Videos get a poster frame as their thumb.

const THUMB_EDGE = 640;
const PREVIEW_EDGE = 2048;
const WATERMARK_LOGO = "/images/sch-logo-512.png";
const WATERMARK_TEXT = "SYNERGY CAPTURE FILMS  \u00b7  PROOF";

export type Derivatives = {
  width: number | null;
  height: number | null;
  thumb: Blob | null;
  preview: Blob | null;
  previewWm: Blob | null;
};

let logoPromise: Promise<HTMLImageElement | null> | null = null;
function watermarkLogo(): Promise<HTMLImageElement | null> {
  logoPromise ??= new Promise((ok) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => ok(null);
    img.src = WATERMARK_LOGO;
  });
  return logoPromise;
}

function scaled(src: CanvasImageSource, sw: number, sh: number, edge: number): HTMLCanvasElement {
  const scale = Math.min(1, edge / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const jpeg = (canvas: HTMLCanvasElement, q: number) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", q));

/** Diagonal repeated text plus the SCH mark in the centre. Hard to crop out, light on the eye. */
export function drawWatermark(ctx: CanvasRenderingContext2D, w: number, h: number, logo: HTMLImageElement | null) {
  const unit = Math.max(w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 7);
  const size = Math.round(unit * 0.022);
  ctx.font = `600 ${size}px Inter, Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const stepX = ctx.measureText(WATERMARK_TEXT).width + size * 4;
  const stepY = size * 6;
  for (let y = -unit; y <= unit; y += stepY) {
    const offset = (Math.round(y / stepY) % 2) * (stepX / 2);
    for (let x = -unit * 1.2; x <= unit * 1.2; x += stepX) {
      ctx.lineWidth = Math.max(1, size / 14);
      ctx.strokeStyle = "rgba(0,0,0,0.16)";
      ctx.strokeText(WATERMARK_TEXT, x + offset, y);
      ctx.fillStyle = "rgba(255,255,255,0.30)";
      ctx.fillText(WATERMARK_TEXT, x + offset, y);
    }
  }
  ctx.restore();
  if (logo) {
    const lw = Math.round(Math.min(w, h) * 0.26);
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.drawImage(logo, (w - lw) / 2, (h - lw) / 2, lw, lw);
    ctx.restore();
  }
}

async function imageDerivatives(file: File): Promise<Derivatives> {
  const bmp = await createImageBitmap(file);
  try {
    const thumb = await jpeg(scaled(bmp, bmp.width, bmp.height, THUMB_EDGE), 0.82);
    const big = scaled(bmp, bmp.width, bmp.height, PREVIEW_EDGE);
    const preview = await jpeg(big, 0.86);
    const ctx = big.getContext("2d")!;
    drawWatermark(ctx, big.width, big.height, await watermarkLogo());
    const previewWm = await jpeg(big, 0.84);
    return { width: bmp.width, height: bmp.height, thumb, preview, previewWm };
  } finally {
    bmp.close();
  }
}

async function videoPoster(file: File): Promise<Derivatives> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.playsInline = true;
  try {
    await new Promise<void>((ok, fail) => {
      const t = setTimeout(() => fail(new Error("timeout")), 10000);
      video.onloadeddata = () => { clearTimeout(t); ok(); };
      video.onerror = () => { clearTimeout(t); fail(new Error("decode")); };
      video.src = url;
    });
    await new Promise<void>((ok) => {
      const t = setTimeout(ok, 4000);
      video.onseeked = () => { clearTimeout(t); ok(); };
      video.currentTime = Math.min(2, (video.duration || 4) / 4);
    });
    const thumb = await jpeg(scaled(video, video.videoWidth, video.videoHeight, THUMB_EDGE), 0.82);
    return { width: video.videoWidth || null, height: video.videoHeight || null, thumb, preview: null, previewWm: null };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

const NONE: Derivatives = { width: null, height: null, thumb: null, preview: null, previewWm: null };

export async function makeDerivatives(file: File, kind: "image" | "video" | "other"): Promise<Derivatives> {
  try {
    if (kind === "image") return await imageDerivatives(file);
    if (kind === "video") return await videoPoster(file);
  } catch {
    /* an unreadable file still uploads, just without previews */
  }
  return NONE;
}

// Only a couple of big images are decoded at once, to keep memory steady.
let decoding = 0;
const decodeQueue: (() => void)[] = [];
async function withDecodeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (decoding >= 2) await new Promise<void>((ok) => decodeQueue.push(ok));
  decoding++;
  try {
    return await fn();
  } finally {
    decoding--;
    decodeQueue.shift()?.();
  }
}

// ── Transport ───────────────────────────────────────────────────────────────

class HttpError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

function put(url: string, body: Blob, contentType: string | null, onProgress: (loaded: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new HttpError(xhr.status)));
    xhr.onerror = () => reject(new Error("network"));
    xhr.ontimeout = () => reject(new Error("timeout"));
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    xhr.send(body);
  });
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    const t = setTimeout(ok, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      fail(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });

async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal, onRetry?: () => void): Promise<T> {
  const waits = [1000, 3000, 6000, 12000, 20000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      // 403 usually means the link expired; the caller re-prepares the file.
      if (e instanceof HttpError && e.status === 403) throw e;
      if (attempt >= waits.length) throw e;
      onRetry?.();
      await sleep(waits[attempt], signal);
    }
  }
}

/** A tiny semaphore so the whole upload never has more than N requests in flight. */
function limiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((ok) => queue.push(ok));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

// ── The upload run ──────────────────────────────────────────────────────────

export type CompleteInfo = {
  crc32: number;
  thumbnail: boolean;
  preview: boolean;
  previewWm: boolean;
  width: number | null;
  height: number | null;
};

export type FileState = "waiting" | "uploading" | "done" | "failed";

export type UploadCallbacks = {
  prepare: (fileId: string) => Promise<{ prepared?: PreparedFile; error?: string }>;
  complete: (fileId: string, info: CompleteInfo) => Promise<{ error?: string }>;
  onFile: (fileId: string, state: FileState, error?: string) => void;
  onBytes: (uploadedBytes: number) => void;
  onRetry?: () => void;
};

export async function uploadFiles(
  items: { started: StartedFile; file: File }[],
  cb: UploadCallbacks,
  signal: AbortSignal,
  opts: { fileConcurrency?: number; requestConcurrency?: number } = {}
): Promise<{ done: number; failed: number }> {
  const requests = limiter(opts.requestConcurrency ?? 4);
  const confirmed = new Map<string, number>(); // bytes per file that are safely stored
  const inflight = new Map<string, number>(); // bytes of requests in progress
  const report = () => {
    let total = 0;
    for (const v of confirmed.values()) total += v;
    for (const v of inflight.values()) total += v;
    cb.onBytes(total);
  };

  let done = 0;
  let failed = 0;
  const queue = [...items];

  async function one(started: StartedFile, file: File) {
    if (file.size !== started.size) throw new Error("The file changed after it was selected");
    // Checksum the file alongside the upload (needed for "Download all").
    const crcPromise = crc32OfBlob(file, signal);
    crcPromise.catch(() => undefined);
    let prepared: PreparedFile | undefined;

    for (let round = 0; round < 3; round++) {
      const prep = await cb.prepare(started.id);
      if (prep.error === "Already uploaded") return false;
      if (prep.error || !prep.prepared) throw new Error(prep.error ?? "Could not prepare the upload");
      prepared = prep.prepared;

      try {
        if (prepared.mode === "single") {
          const p = prepared;
          await requests(() =>
            withRetry(
              () => put(p.url, file, p.contentType, (n) => { inflight.set(started.id, n); report(); }, signal),
              signal,
              cb.onRetry
            )
          );
          inflight.delete(started.id);
          confirmed.set(started.id, file.size);
          report();
        } else {
          const p = prepared;
          confirmed.set(started.id, p.doneBytes);
          report();
          await Promise.all(
            p.parts.map((part) =>
              requests(async () => {
                const start = (part.partNumber - 1) * p.partSize;
                const blob = file.slice(start, Math.min(file.size, start + p.partSize));
                const key = `${started.id}#${part.partNumber}`;
                await withRetry(
                  () => put(part.url, blob, null, (n) => { inflight.set(key, n); report(); }, signal),
                  signal,
                  cb.onRetry
                );
                inflight.delete(key);
                confirmed.set(started.id, (confirmed.get(started.id) ?? 0) + blob.size);
                report();
              })
            )
          );
        }
        break;
      } catch (e) {
        // Expired links (403): prepare again and continue with what is missing.
        if (e instanceof HttpError && e.status === 403 && round < 2) {
          for (const k of [...inflight.keys()]) if (k.startsWith(started.id)) inflight.delete(k);
          continue;
        }
        throw e;
      }
    }

    const sent = { thumbnail: false, preview: false, previewWm: false };
    let dims: { width: number | null; height: number | null } = { width: null, height: null };
    if (prepared && (prepared.thumbUrl || prepared.previewUrl || prepared.previewWmUrl)) {
      const kind = started.contentType.startsWith("image/") ? "image" : started.contentType.startsWith("video/") ? "video" : "other";
      const d = await withDecodeSlot(() => makeDerivatives(file, kind));
      dims = { width: d.width, height: d.height };
      const jobs: [keyof typeof sent, Blob | null, string | null][] = [
        ["thumbnail", d.thumb, prepared.thumbUrl],
        ["preview", d.preview, prepared.previewUrl],
        ["previewWm", d.previewWm, prepared.previewWmUrl],
      ];
      for (const [k, blob, url] of jobs) {
        if (!blob || !url) continue;
        try {
          await requests(() => withRetry(() => put(url, blob, "image/jpeg", () => undefined, signal), signal));
          sent[k] = true;
        } catch (e) {
          if ((e as Error).name === "AbortError") throw e;
        }
      }
    }

    const res = await cb.complete(started.id, { crc32: await crcPromise, ...sent, ...dims });
    if (res.error) throw new Error(res.error);
    return true;
  }

  async function worker() {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      if (signal.aborted) return;
      cb.onFile(next.started.id, "uploading");
      try {
        await one(next.started, next.file);
        confirmed.set(next.started.id, next.file.size);
        report();
        done++;
        cb.onFile(next.started.id, "done");
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        for (const k of [...inflight.keys()]) if (k.startsWith(next.started.id)) inflight.delete(k);
        confirmed.delete(next.started.id);
        report();
        failed++;
        cb.onFile(next.started.id, "failed", e instanceof HttpError ? `Upload refused (${e.status})` : (e as Error).message);
      }
    }
  }

  await Promise.all(Array.from({ length: opts.fileConcurrency ?? 3 }, () => worker()));
  return { done, failed };
}
