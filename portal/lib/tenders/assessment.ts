// The bid/no-bid band (plan §10.2), mirroring tender_assessment_band() in migration 064.
// A test runs both on the same inputs. There is no numeric score: the band is a guide,
// and the administrator's decision is what counts.
import { CRITERIA, KNOCKOUTS, REQUIREMENT_DONE, type Band } from "./vocab.ts";

export type Ratings = Partial<Record<string, string | null | undefined>>;

export function assessmentBand(ratings: Ratings): Band {
  const r = (c: string) => (ratings[c] ? String(ratings[c]) : "unknown");
  const knockout = new Set<string>(KNOCKOUTS);
  let koFail = 0, koPass = 0, weak = 0, unknown = 0;
  for (const c of CRITERIA) {
    const v = r(c);
    if (knockout.has(c) && v === "fail") koFail++;
    if (knockout.has(c) && v === "pass") koPass++;
    if (!knockout.has(c) && v === "weak") weak++;
    if (v === "unknown") unknown++;
  }
  if (koFail > 0) return "blocked";
  if (unknown > 5) return "insufficient";
  if (koPass === 4 && weak === 0) return "favourable";
  return "mixed";
}

/** What still stops a move to decision_pending (the database checks the same). */
export function assessmentGaps(items: { criterion: string; rating: string; note?: string | null }[], recommendation: string | null): string[] {
  const gaps: string[] = [];
  const rated = new Map(items.map((i) => [i.criterion, i]));
  const missing = CRITERIA.filter((c) => !rated.has(c)).length;
  if (missing) gaps.push(`${missing} criteria not rated`);
  const bare = items.filter((i) => i.rating === "unknown" && !(i.note ?? "").trim()).length;
  if (bare) gaps.push(`${bare} unknown without a note`);
  if (!recommendation) gaps.push("no recommendation");
  return gaps;
}

export type Readiness = { mandatoryTotal: number; mandatoryReady: number; ready: boolean; label: string };

/** "3 of 5 mandatory items ready". With no mandatory items the checklist is not a blocker. */
export function readiness(mandatoryTotal: number, mandatoryReady: number): Readiness {
  const ready = mandatoryReady >= mandatoryTotal;
  const label = mandatoryTotal === 0 ? "No mandatory items" : `${mandatoryReady} of ${mandatoryTotal} mandatory ready`;
  return { mandatoryTotal, mandatoryReady, ready, label };
}

export function requirementDone(status: string): boolean {
  return REQUIREMENT_DONE.has(status);
}
