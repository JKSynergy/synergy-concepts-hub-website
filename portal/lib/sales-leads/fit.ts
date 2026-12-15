// Fit assessment for sales leads (Client Acquisition, Phase 2).
// Six criteria rated strong / partial / weak / unknown, and a rule-based band.
// No numeric score and no weights. Unknown is never counted against a prospect.
// The database computes the same band (public.sales_lead_fit_band, migration 054);
// tests/sales-leads-db.test.mjs checks that both agree on every combination.

export const FIT_RATINGS = ["strong", "partial", "weak", "unknown"] as const;
export type FitRating = (typeof FIT_RATINGS)[number];

export const FIT_RATING_LABELS: Record<FitRating, string> = {
  strong: "Strong",
  partial: "Partial",
  weak: "Weak",
  unknown: "Not yet known",
};

export const FIT_CRITERIA = [
  { key: "fit_need", label: "Need", question: "Is there a clear problem we can solve?" },
  { key: "fit_service", label: "Service fit", question: "Do we offer what they need, in one of the four businesses?" },
  { key: "fit_budget", label: "Budget", question: "Can they afford it at our prices?" },
  { key: "fit_timing", label: "Timing", question: "Will they decide within a useful time?" },
  { key: "fit_access", label: "Access", question: "Can we reach the person who decides?" },
  { key: "fit_value", label: "Value", question: "Is it worth our effort: size, repeat work, reference value?" },
] as const;
export type FitKey = (typeof FIT_CRITERIA)[number]["key"];
export type FitRatings = Record<FitKey, FitRating>;

export const FIT_BANDS = ["strong", "possible", "weak", "insufficient"] as const;
export type FitBand = (typeof FIT_BANDS)[number];
export const FIT_BAND_LABELS: Record<FitBand, string> = {
  strong: "Strong fit",
  possible: "Possible fit",
  weak: "Weak fit",
  insufficient: "Not enough information",
};
/** Bands a person may choose when overriding (never "not enough information"). */
export const FIT_OVERRIDES = ["strong", "possible", "weak"] as const;
export type FitOverride = (typeof FIT_OVERRIDES)[number];

/** The rules, in the order they are applied. Shown on screen as written here. */
export const FIT_RULES = [
  "Weak fit: need or service fit is weak, or three or more criteria are weak.",
  "Not enough information: fewer than three criteria assessed.",
  "Strong fit: four or more strong and none weak.",
  "Possible fit: everything else.",
] as const;

const norm = (v: string | null | undefined): FitRating =>
  (FIT_RATINGS as readonly string[]).includes(v ?? "") ? (v as FitRating) : "unknown";

export function fitBand(r: Partial<Record<FitKey, string | null>>): FitBand {
  const vals = FIT_CRITERIA.map((c) => norm(r[c.key]));
  const weak = vals.filter((v) => v === "weak").length;
  const strong = vals.filter((v) => v === "strong").length;
  const assessed = vals.filter((v) => v !== "unknown").length;
  if (norm(r.fit_need) === "weak" || norm(r.fit_service) === "weak" || weak >= 3) return "weak";
  if (assessed < 3) return "insufficient";
  if (strong >= 4 && weak === 0) return "strong";
  return "possible";
}

const listLabels = (keys: FitKey[]) => {
  const names = keys.map((k) => FIT_CRITERIA.find((c) => c.key === k)!.label.toLowerCase());
  return names.length ? ` (${names.join(", ")})` : "";
};

/** Why the band was assigned, in plain words, e.g. "4 strong (need, service fit, budget, access), 2 not yet known". */
export function explainFit(r: Partial<Record<FitKey, string | null>>): { band: FitBand; reason: string; summary: string } {
  const band = fitBand(r);
  const by = (rating: FitRating) => FIT_CRITERIA.filter((c) => norm(r[c.key]) === rating).map((c) => c.key as FitKey);
  const strong = by("strong");
  const partial = by("partial");
  const weak = by("weak");
  const unknown = by("unknown");
  const parts = [
    strong.length ? `${strong.length} strong${listLabels(strong)}` : null,
    partial.length ? `${partial.length} partial${listLabels(partial)}` : null,
    weak.length ? `${weak.length} weak${listLabels(weak)}` : null,
    unknown.length ? `${unknown.length} not yet known` : null,
  ].filter(Boolean);
  const summary = parts.join(", ");
  let reason: string;
  if (band === "weak") {
    const key = weak.find((k) => k === "fit_need" || k === "fit_service");
    reason = key ? `${listLabels([key]).slice(2, -1).replace(/^./, (c) => c.toUpperCase())} is weak.` : "Three or more criteria are weak.";
  } else if (band === "insufficient") {
    reason = `Only ${6 - unknown.length} of 6 criteria assessed; at least 3 are needed. Unknown is not counted against the prospect.`;
  } else if (band === "strong") {
    reason = "Four or more criteria are strong and none is weak.";
  } else {
    reason = weak.length ? "Enough is known, with some weak points." : "Enough is known, but fewer than four criteria are strong.";
  }
  return { band, reason, summary };
}
