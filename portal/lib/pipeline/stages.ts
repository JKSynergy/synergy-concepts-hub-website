// The sales pipeline's fixed vocabulary (Client Acquisition, Phase 3). Each list
// mirrors migration 057; tests/opportunities-unit.test.ts keeps them identical.
// The stages are fixed: nobody can add, remove, rename or reorder them.

type Option<T extends string> = { value: T; label: string };
const opts = <T extends string>(o: Option<T>[]) => o;

export const STAGES = [
  { value: "opened", label: "Opened", position: 1, outcome: "open" },
  { value: "discovery", label: "Discovery", position: 2, outcome: "open" },
  { value: "needs_confirmed", label: "Needs confirmed", position: 3, outcome: "open" },
  { value: "solution", label: "Solution development", position: 4, outcome: "open" },
  { value: "proposal_preparation", label: "Proposal preparation", position: 5, outcome: "open" },
  { value: "proposal_submitted", label: "Proposal submitted", position: 6, outcome: "open" },
  { value: "follow_up", label: "Follow-up", position: 7, outcome: "open" },
  { value: "negotiation", label: "Negotiation", position: 8, outcome: "open" },
  { value: "decision_pending", label: "Decision pending", position: 9, outcome: "open" },
  { value: "won", label: "Won", position: 10, outcome: "won" },
  { value: "lost", label: "Lost", position: 11, outcome: "lost" },
  { value: "closed", label: "Closed without decision", position: 12, outcome: "closed" },
] as const;

export type Stage = (typeof STAGES)[number]["value"];
export type Outcome = "open" | "won" | "lost" | "closed";

export const STAGE_CODES: readonly Stage[] = STAGES.map((s) => s.value);
export const OPEN_STAGES = STAGES.filter((s) => s.outcome === "open");
export const TERMINAL_STAGES = STAGES.filter((s) => s.outcome !== "open");

export function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGE_CODES as readonly string[]).includes(v);
}

export function stageLabel(v: string | null | undefined): string {
  return STAGES.find((s) => s.value === v)?.label ?? String(v ?? "");
}

export function stagePosition(v: string): number {
  return STAGES.find((s) => s.value === v)?.position ?? 0;
}

export function stageOutcome(v: string): Outcome {
  return (STAGES.find((s) => s.value === v)?.outcome ?? "open") as Outcome;
}

export const OUTCOMES = opts([
  { value: "open", label: "Open" },
  { value: "won", label: "Won" },
  { value: "lost", label: "Lost" },
  { value: "closed", label: "Closed" },
] as const);

export const WON_REASONS = opts([
  { value: "price", label: "Price" },
  { value: "quality", label: "Quality or portfolio" },
  { value: "relationship", label: "Relationship" },
  { value: "referral", label: "Referral or reputation" },
  { value: "availability", label: "Speed or availability" },
  { value: "scope_fit", label: "Scope fit" },
  { value: "other", label: "Other" },
] as const);

export const LOST_REASONS = opts([
  { value: "competitor", label: "Chose a competitor" },
  { value: "price", label: "Price" },
  { value: "no_budget", label: "No budget" },
  { value: "timing", label: "Timing" },
  { value: "scope_changed", label: "Scope changed" },
  { value: "in_house", label: "Did it in-house" },
  { value: "unresponsive", label: "Unresponsive" },
  { value: "other", label: "Other" },
] as const);

export const CLOSED_REASONS = opts([
  { value: "withdrawn", label: "Withdrawn by Synergy" },
  { value: "cancelled", label: "Cancelled by the prospect" },
  { value: "no_response", label: "No response" },
  { value: "created_in_error", label: "Created in error" },
  { value: "duplicate", label: "Duplicate" },
  { value: "other", label: "Other" },
] as const);

export function reasonsFor(outcome: string) {
  if (outcome === "won") return WON_REASONS;
  if (outcome === "lost") return LOST_REASONS;
  if (outcome === "closed") return CLOSED_REASONS;
  return [] as Option<string>[];
}

export function reasonLabel(outcome: string, reason: string | null | undefined): string {
  return reasonsFor(outcome).find((r) => r.value === reason)?.label ?? String(reason ?? "");
}

export const VALUE_STATUSES = opts([
  { value: "unknown", label: "Not yet known" },
  { value: "estimated", label: "Estimate" },
  { value: "confirmed", label: "Agreed" },
] as const);

export const CURRENCIES = ["UGX", "USD"] as const;
export type Currency = (typeof CURRENCIES)[number];

/** What is missing for a stage: the codes raised by opportunity_gaps_for (058). */
export const STAGE_GAPS: Record<string, string> = {
  owner: "an owner",
  next_action: "a next action and its date",
  description: "a description of what they need (20 characters or more)",
  value: "an estimated or agreed value",
  expected_close: "an expected close date",
  confirmed_value: "the agreed value and currency",
  outcome_reason: "a reason",
  outcome_note: "a note explaining the reason",
  close_date: "the close date",
};

/** Entry criteria per stage, for the screens (the database enforces them). */
export function stageRequirements(stage: string): string[] {
  const pos = stagePosition(stage);
  const out: string[] = [];
  if (pos >= 2 && pos <= 9) out.push(STAGE_GAPS.owner, STAGE_GAPS.next_action);
  if (pos >= 3 && pos <= 9) out.push(STAGE_GAPS.description);
  if (pos >= 6 && pos <= 9) out.push(STAGE_GAPS.value, STAGE_GAPS.expected_close);
  if (stage === "won") out.push(STAGE_GAPS.confirmed_value, "a reason", "the close date");
  if (stage === "lost" || stage === "closed") out.push("a reason", "the close date");
  return out;
}

export type TransitionKind = "forward" | "backward" | "win" | "finish";
export type Transition = {
  from_stage: string;
  to_stage: string;
  kind: TransitionKind;
  allowed: boolean;
  note_required: boolean;
  adjustable: boolean;
};

/** The seeded matrix from migration 057 (a test checks the SQL seed matches). */
export function defaultTransitions(): Transition[] {
  const out: Transition[] = [];
  for (const f of OPEN_STAGES) {
    for (const t of STAGES) {
      if (t.value === f.value || t.value === "opened") continue;
      const kind: TransitionKind =
        t.outcome === "won" ? "win" : t.outcome !== "open" ? "finish" : t.position > f.position ? "forward" : "backward";
      out.push({
        from_stage: f.value,
        to_stage: t.value,
        kind,
        allowed: kind === "win" ? f.position >= 6 : true,
        note_required: kind === "backward",
        adjustable: !(kind === "finish" || (kind === "win" && f.value === "opened")),
      });
    }
  }
  return out;
}

/** The moves offered from a stage, given the live matrix. */
export function allowedMoves(from: string, matrix: Transition[]): Transition[] {
  return matrix
    .filter((t) => t.from_stage === from && t.allowed)
    .sort((a, b) => stagePosition(a.to_stage) - stagePosition(b.to_stage));
}
