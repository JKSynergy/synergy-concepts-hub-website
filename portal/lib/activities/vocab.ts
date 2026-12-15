// Vocabulary for activities and follow-ups (Client Acquisition, Phase 4). The values
// match the CHECK constraints in migration 060; the labels are what people see.

export const ACTIVITY_KINDS = ["call", "meeting", "email", "note", "task", "other"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export const KIND_LABELS: Record<ActivityKind, string> = {
  call: "Call",
  meeting: "Meeting",
  email: "Email",
  note: "Note",
  task: "Task",
  other: "Other",
};

export const ACTIVITY_STATUSES = ["planned", "completed", "cancelled"] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];
export const STATUS_LABELS: Record<ActivityStatus, string> = {
  planned: "Planned",
  completed: "Done",
  cancelled: "Cancelled",
};

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

export const DIRECTIONS = ["inbound", "outbound"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const DIRECTION_LABELS: Record<Direction, string> = { inbound: "Inbound", outbound: "Outbound" };

/** Calls and meetings need an outcome when completed (decision A16). */
export const OUTCOME_REQUIRED = new Set<ActivityKind>(["call", "meeting"]);
/** Direction applies to calls and emails only (decision A17). */
export const HAS_DIRECTION = new Set<ActivityKind>(["call", "email"]);
/** A note records something; it is never planned and cannot be reopened. */
export const RECORD_ONLY = new Set<ActivityKind>(["note"]);

export const HISTORY_LABELS: Record<string, string> = {
  created: "Created",
  updated: "Edited",
  assigned: "Owner changed",
  rescheduled: "Rescheduled",
  completed: "Completed",
  cancelled: "Cancelled",
  reopened: "Reopened",
  archived: "Archived",
  link_added: "Linked",
  link_removed: "Link removed",
};

export const NOTICE_EVENTS = ["assigned", "rescheduled", "completed", "cancelled", "reopened"] as const;
export type NoticeEvent = (typeof NOTICE_EVENTS)[number];
export const NOTICE_LABELS: Record<NoticeEvent, string> = {
  assigned: "assigned you",
  rescheduled: "rescheduled",
  completed: "completed",
  cancelled: "cancelled",
  reopened: "reopened",
};
export const PREFERENCE_KEYS = ["notify_assigned", "notify_rescheduled", "notify_completed", "notify_cancelled", "notify_reopened"] as const;
export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];
export const PREFERENCE_LABELS: Record<PreferenceKey, string> = {
  notify_assigned: "Someone gives me a follow-up",
  notify_rescheduled: "Someone reschedules one of my follow-ups",
  notify_completed: "Someone completes a follow-up I own or created",
  notify_cancelled: "Someone cancels a follow-up I own or created",
  notify_reopened: "Someone reopens a follow-up I own or created",
};

export const LINK_KINDS = ["contacts", "leads", "opportunities", "tenders"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const MAX_LINKS = 20;

export const isKind = (v: unknown): v is ActivityKind => typeof v === "string" && (ACTIVITY_KINDS as readonly string[]).includes(v);
export const isStatus = (v: unknown): v is ActivityStatus => typeof v === "string" && (ACTIVITY_STATUSES as readonly string[]).includes(v);
export const isPriority = (v: unknown): v is Priority => typeof v === "string" && (PRIORITIES as readonly string[]).includes(v);
export const isDirection = (v: unknown): v is Direction => typeof v === "string" && (DIRECTIONS as readonly string[]).includes(v);
