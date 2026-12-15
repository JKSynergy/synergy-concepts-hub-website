// Dates for lead qualification. Synergy works in Kampala time.

/** Today in Kampala, as YYYY-MM-DD, for "overdue" next actions. */
export function todayInKampala(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
}

/** "2027-01-10" -> "10 Jan 2027" (date only, no time-zone shift). */
export function formatDay(d: string | null | undefined): string {
  if (!d) return "";
  return new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
}

/** Statuses in which a next action is still being worked. */
export const ACTIVE_STATUSES = new Set(["new", "assessing", "awaiting_info", "qualified", "on_hold"]);

export function isOverdue(status: string, nextActionOn: string | null | undefined, today: string): boolean {
  return ACTIVE_STATUSES.has(status) && Boolean(nextActionOn) && String(nextActionOn).slice(0, 10) < today;
}
