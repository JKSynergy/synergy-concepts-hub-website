// Kampala dates and times for activities. Uganda keeps East Africa Time (UTC+3) all
// year, with no daylight saving, so a local Kampala time is turned into an absolute
// moment by adding "+03:00". Everything is computed when the page loads; nothing is
// stored as "overdue" (decision: due-today and overdue are computed on page load).
import { todayInKampala } from "../sales-leads/dates.ts";

export { todayInKampala };
export const KAMPALA_OFFSET = "+03:00";
const TZ = "Africa/Kampala";

const LOCAL_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;

/** "14:30" or "14:30:00" -> "14:30"; anything else -> null. */
export function normaliseTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = TIME_RE.exec(v.trim());
  return m ? `${m[1]}:${m[2]}` : null;
}

/** A datetime-local value ("2026-12-15T14:30") read as Kampala time -> ISO with offset. */
export function kampalaLocalToIso(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = LOCAL_RE.exec(v.trim());
  if (!m) return null;
  const iso = `${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}${KAMPALA_OFFSET}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** An absolute moment -> "2026-12-15T14:30" in Kampala, for datetime-local inputs. */
export function isoToKampalaLocal(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const k = new Date(d.getTime() + 3 * 3600_000);
  return k.toISOString().slice(0, 16);
}

/** The moment a follow-up becomes overdue: its time, or the end of its day, in Kampala. */
export function dueMoment(dueOn: string | null | undefined, dueTime?: string | null): Date | null {
  if (!dueOn) return null;
  const t = normaliseTime(dueTime ?? "") ?? null;
  return new Date(`${String(dueOn).slice(0, 10)}T${t ? `${t}:00` : "23:59:59"}${KAMPALA_OFFSET}`);
}

export type DueState = "overdue" | "today" | "upcoming";

/** Only planned follow-ups have a due state. Overdue once the due moment has passed. */
export function dueState(
  status: string,
  dueOn: string | null | undefined,
  dueTime: string | null | undefined,
  now: Date = new Date()
): DueState | null {
  if (status !== "planned") return null;
  const at = dueMoment(dueOn, dueTime);
  if (!at) return null;
  if (at.getTime() < now.getTime()) return "overdue";
  return String(dueOn).slice(0, 10) === todayInKampala(now) ? "today" : "upcoming";
}

/** "15 Dec 2026, 14:30" in Kampala. */
export function formatMoment(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ,
  });
}

/**
 * A stored due moment (history rows keep only the moment). A follow-up with no time is due at
 * 23:59:59 Kampala, shown as "17 Dec 2026 (end of day)" rather than a misleading "23:59".
 */
export function formatDueMoment(iso: string | Date | null | undefined): string {
  const local = isoToKampalaLocal(iso);
  if (!local) return "";
  if (local.slice(11, 16) === "23:59") return `${formatDue(local.slice(0, 10))} (end of day)`;
  return formatMoment(iso);
}

/** "15 Dec 2026" or "15 Dec 2026, 09:30" for a due date and optional time. */
export function formatDue(dueOn: string | null | undefined, dueTime?: string | null): string {
  if (!dueOn) return "";
  const day = new Date(`${String(dueOn).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
  const t = normaliseTime(dueTime ?? "");
  return t ? `${day}, ${t}` : day;
}

/** Add whole days to a YYYY-MM-DD date. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
