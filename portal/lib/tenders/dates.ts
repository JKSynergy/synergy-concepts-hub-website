// Kampala deadlines for tenders (plan §12.2). Deadlines are facts about the procurement,
// stored as absolute moments and shown in Kampala time (UTC+3 all year). Due states are
// computed when the page loads; nothing is stored as "overdue" and nothing is scheduled.
import { addDays, formatMoment, isoToKampalaLocal, kampalaLocalToIso, KAMPALA_OFFSET } from "../activities/dates.ts";
import { formatDay, todayInKampala } from "../sales-leads/dates.ts";

export { addDays, formatDay, formatMoment, isoToKampalaLocal, kampalaLocalToIso, todayInKampala, KAMPALA_OFFSET };

/** The Kampala calendar date of a moment, YYYY-MM-DD. */
export function kampalaDate(iso: string | Date | null | undefined): string | null {
  const local = isoToKampalaLocal(iso);
  return local ? local.slice(0, 10) : null;
}

/** "10:00" in Kampala. */
export function kampalaTime(iso: string | Date | null | undefined): string {
  const local = isoToKampalaLocal(iso);
  return local ? local.slice(11, 16) : "";
}

const dayDiff = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export type DeadlineState = { tone: "passed" | "today" | "soon" | "later"; text: string; days: number };

/**
 * "Deadline passed", "Submission today 10:00", "Submission in 3 days", by Kampala calendar
 * days. Soon means within 7 days (the navigation count uses the same window).
 */
export function deadlineState(iso: string | Date | null | undefined, label = "Submission", now: Date = new Date()): DeadlineState | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const today = todayInKampala(now);
  const day = kampalaDate(at)!;
  const days = dayDiff(today, day);
  if (at.getTime() <= now.getTime()) return { tone: "passed", text: `${label} deadline passed`, days };
  if (days === 0) return { tone: "today", text: `${label} today ${kampalaTime(at)}`, days };
  if (days === 1) return { tone: "soon", text: `${label} tomorrow ${kampalaTime(at)}`, days };
  return { tone: days <= 7 ? "soon" : "later", text: `${label} in ${days} days`, days };
}

/** "Clarifications close in 2 days" style text for the secondary dates. */
export function closesState(iso: string | Date | null | undefined, what: string, now: Date = new Date()): DeadlineState | null {
  const s = deadlineState(iso, what, now);
  if (!s) return null;
  if (s.tone === "passed") return { ...s, text: `${what} closed` };
  if (s.tone === "today") return { ...s, text: `${what} close today ${kampalaTime(iso)}` };
  if (s.days === 1) return { ...s, text: `${what} close tomorrow` };
  return { ...s, text: `${what} close in ${s.days} days` };
}

/** Expiry of a library document: "Expired", "Expires in N days" within the warning window. */
export function expiryState(expiresOn: string | null | undefined, today: string, windowDays = 30): { tone: "expired" | "soon" | "ok"; text: string } | null {
  if (!expiresOn) return null;
  const d = String(expiresOn).slice(0, 10);
  const days = dayDiff(today, d);
  if (days < 0) return { tone: "expired", text: `Expired ${formatDay(d)}` };
  if (days === 0) return { tone: "soon", text: "Expires today" };
  if (days <= windowDays) return { tone: "soon", text: `Expires in ${days} day${days === 1 ? "" : "s"}` };
  return { tone: "ok", text: `Valid until ${formatDay(d)}` };
}

// ── "Plan follow-ups" (plan §12.3) ─────────────────────────────────────────────────────────
// Suggestions only: the person ticks and adjusts them, and each one becomes an ordinary
// Phase 4 follow-up owned by the tender owner and linked to the tender.
export type FollowUpSuggestion = { key: string; subject: string; kind: "task" | "meeting" | "call"; due_on: string; due_time: string | null };

export type SuggestionInput = {
  status: string;
  clarification_deadline_at?: string | null;
  site_visit_at?: string | null;
  internal_review_due_on?: string | null;
  submission_deadline_at?: string | null;
  expected_decision_on?: string | null;
  submitted_at?: string | null;
  registration_valid_until?: string | null;
};

export function suggestFollowUps(t: SuggestionInput, now: Date = new Date()): FollowUpSuggestion[] {
  const today = todayInKampala(now);
  const out: FollowUpSuggestion[] = [];
  const add = (key: string, subject: string, kind: FollowUpSuggestion["kind"], day: string | null, time: string | null = null) => {
    if (!day) return;
    const due = day < today ? today : day;
    out.push({ key, subject, kind, due_on: due, due_time: day < today ? null : time });
  };
  const pre = ["identified", "screening", "assessing", "decision_pending", "preparing", "internal_review", "approved"].includes(t.status);
  if (pre && t.clarification_deadline_at && new Date(t.clarification_deadline_at) > now) {
    add("clarifications", "Submit clarification questions", "task", addDays(kampalaDate(t.clarification_deadline_at)!, -2));
  }
  if (pre && t.site_visit_at && new Date(t.site_visit_at) > now) {
    add("site_visit", "Attend the site visit", "meeting", kampalaDate(t.site_visit_at), kampalaTime(t.site_visit_at));
  }
  if (pre && t.internal_review_due_on && String(t.internal_review_due_on).slice(0, 10) >= today) {
    add("internal_review", "Internal review of the bid", "task", String(t.internal_review_due_on).slice(0, 10));
  }
  if (pre && t.submission_deadline_at && new Date(t.submission_deadline_at) > now) {
    add("submit", "Submit the bid", "task", addDays(kampalaDate(t.submission_deadline_at)!, -1));
  }
  if (t.status === "submitted" || t.status === "evaluation") {
    const day = t.expected_decision_on ? String(t.expected_decision_on).slice(0, 10)
      : t.submitted_at ? addDays(kampalaDate(t.submitted_at)!, 14) : null;
    add("decision", "Follow up on the decision", "call", day);
  }
  if (t.status === "awarded" && t.registration_valid_until) {
    add("renewal", "Renew the supplier registration", "task", addDays(String(t.registration_valid_until).slice(0, 10), -30));
  }
  return out;
}
