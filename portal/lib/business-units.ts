// The four Synergy businesses. Mirrors public.business_units (migration 051);
// tests/business-units.test.ts checks the two stay identical.

export const BUSINESS_UNITS = [
  { code: "concepts_hub", name: "Synergy Concepts Hub", shortName: "Concepts Hub" },
  { code: "capture_films", name: "Synergy Capture Films", shortName: "Capture Films" },
  { code: "creative_hub", name: "Synergy Creative Hub", shortName: "Creative Hub" },
  { code: "academy", name: "Synergy Multimedia Academy", shortName: "Multimedia Academy" },
] as const;

export type BusinessCode = (typeof BUSINESS_UNITS)[number]["code"];

export const BUSINESS_CODES: readonly BusinessCode[] = BUSINESS_UNITS.map((b) => b.code);

export function isBusinessCode(value: unknown): value is BusinessCode {
  return typeof value === "string" && (BUSINESS_CODES as readonly string[]).includes(value);
}

export function businessLabel(code: string): string {
  return BUSINESS_UNITS.find((b) => b.code === code)?.shortName ?? code;
}
