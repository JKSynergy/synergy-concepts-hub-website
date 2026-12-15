// File checks for tender and library uploads (plan §11.1). The server reads the uploaded
// object and checks its first bytes, so a declared content type is never trusted. Office
// files must be OOXML zips with the expected main part and without macros or ActiveX.
// These checks are not antivirus scanning, which is not available: staff should open
// downloaded files with normal care.
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { FILE_TYPES, MAX_FILE_BYTES, type FileMime } from "./vocab.ts";

export type FileCheck = { ok: true; mime: FileMime; sha256: string; size: number } | { ok: false; error: string };

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x);
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const OOXML_MAIN: Record<string, string> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word/document.xml",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xl/workbook.xml",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "ppt/presentation.xml",
};
/** Parts that mean macros or active content. */
const MACRO_PART = /(^|\/)(vbaProject\.bin|vbaData\.xml)$|^xl\/macrosheets\/|^xl\/dialogsheets\/|(^|\/)activeX\//i;

export function isAllowedMime(v: unknown): v is FileMime {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(FILE_TYPES, v);
}

/** The extension must belong to the declared type (e.g. ".docm" never passes). */
export function extensionMatches(name: string, mime: FileMime): boolean {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? "").toLowerCase();
  return (FILE_TYPES[mime].ext as readonly string[]).includes(ext);
}

/** A storage-safe file name: letters, digits, dot, dash, underscore; starts with a letter or digit. */
export function safeFileName(name: unknown, mime: FileMime): string {
  const raw = typeof name === "string" ? name : "";
  const base = raw.split(/[\\/]/).pop() ?? "";
  const ext = FILE_TYPES[mime].ext[0];
  let stem = base.replace(/\.[^.]*$/, "").normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[.-]+$/, "").slice(0, 100);
  if (!stem) stem = "document";
  return `${stem}.${ext}`;
}

type ZipEntry = { name: string; method: number; compressedSize: number; localOffset: number };

/** Read the central directory of a zip. Returns null if it is not a well-formed zip. */
export function zipEntries(b: Uint8Array): ZipEntry[] | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) return null;
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    if (p + 46 + nameLen > b.length) return null;
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    out.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function readEntry(b: Uint8Array, e: ZipEntry): string | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (e.localOffset + 30 > b.length || dv.getUint32(e.localOffset, true) !== 0x04034b50) return null;
  const start = e.localOffset + 30 + dv.getUint16(e.localOffset + 26, true) + dv.getUint16(e.localOffset + 28, true);
  if (e.compressedSize > 2_000_000 || start + e.compressedSize > b.length) return null;
  const data = b.subarray(start, start + e.compressedSize);
  try {
    const raw = e.method === 0 ? data : e.method === 8 ? inflateRawSync(data, { maxOutputLength: 4_000_000 }) : null;
    return raw ? new TextDecoder().decode(raw) : null;
  } catch {
    return null;
  }
}

/** Check the bytes of an uploaded file against the declared type. */
export function inspectFile(bytes: Uint8Array, declared: unknown, name: string): FileCheck {
  if (!isAllowedMime(declared)) return { ok: false, error: "Upload a PDF, Word, Excel, PowerPoint, JPEG or PNG file." };
  if (bytes.length === 0) return { ok: false, error: "The file is empty." };
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, error: "The file must be 20 MB or smaller." };
  if (!extensionMatches(name, declared)) return { ok: false, error: "The file name does not match its type." };
  const mime = declared;
  if (mime === "application/pdf" && !startsWith(bytes, PDF)) return { ok: false, error: "This is not a valid PDF file." };
  if (mime === "image/jpeg" && !startsWith(bytes, JPEG)) return { ok: false, error: "This is not a valid JPEG image." };
  if (mime === "image/png" && !startsWith(bytes, PNG)) return { ok: false, error: "This is not a valid PNG image." };
  if (OOXML_MAIN[mime]) {
    if (!startsWith(bytes, ZIP)) return { ok: false, error: "This is not a valid Office file." };
    const entries = zipEntries(bytes);
    if (!entries) return { ok: false, error: "This Office file could not be read." };
    const names = entries.map((e) => e.name);
    if (names.some((n) => MACRO_PART.test(n))) return { ok: false, error: "Office files with macros or ActiveX controls are not accepted." };
    if (!names.includes(OOXML_MAIN[mime])) return { ok: false, error: "The file is not the Office type its name says." };
    const ct = entries.find((e) => e.name === "[Content_Types].xml");
    const xml = ct ? readEntry(bytes, ct) : null;
    if (!xml) return { ok: false, error: "This Office file could not be read." };
    if (/macroEnabled|vbaProject|ms-office\.activeX/i.test(xml)) {
      return { ok: false, error: "Office files with macros or ActiveX controls are not accepted." };
    }
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { ok: true, mime, sha256, size: bytes.length };
}
