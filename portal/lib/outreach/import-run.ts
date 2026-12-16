// Runs an import plan (lib/outreach/prospects.ts) through the portal's audited functions only.
// The adapter is a signed-in Supabase client in the script and a PGlite session in tests.
// Idempotent: organisations are found by their sheet reference and events by their mail message id,
// so running it again creates nothing new.
import type { ImportPlan } from "./prospects.ts";

export type DbError = { code?: string; message?: string; hint?: string } | null;
export type Adapter = {
  /** Calls a public function with named arguments. */
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: DbError }>;
  /** The id of the organisation with this outside reference, or null. */
  orgByRef: (ref: string) => Promise<string | null>;
  /** Lead reference and id for an organisation's sheet reference, or null. */
  leadByRef: (ref: string) => Promise<{ id: string; reference: string } | null>;
};

export type ImportReport = {
  mode: "dry-run" | "apply";
  orgs: { created: number; existing: number; skipped: number };
  events: { created: number; duplicate: number; unmatched: number; failed: number };
  leads_created: number;
  problems: string[];
  writeback: { prospect_id: string; portal_org_id: string | null; portal_lead_reference: string | null; outreach_state: string }[];
};

export async function runImport(
  plan: ImportPlan, db: Adapter,
  opts: { apply: boolean; ownerId: string; confirmDuplicates?: boolean },
): Promise<ImportReport> {
  const report: ImportReport = {
    mode: opts.apply ? "apply" : "dry-run",
    orgs: { created: 0, existing: 0, skipped: 0 },
    events: { created: 0, duplicate: 0, unmatched: 0, failed: 0 },
    leads_created: 0,
    problems: [...plan.problems],
    writeback: [],
  };
  const orgIds = new Map<string, string | null>();
  for (const o of plan.orgs) {
    for (const issue of o.issues) report.problems.push(`${o.prospect_id}: ${issue}`);
    const existing = await db.orgByRef(o.external_ref);
    if (existing) {
      report.orgs.existing++;
      orgIds.set(o.prospect_id, existing);
      continue;
    }
    if (!opts.apply) {
      report.orgs.created++;
      orgIds.set(o.prospect_id, null);
      continue;
    }
    const saved = await db.rpc("save_organization", { p_id: null, p: o.payload, p_confirm_duplicate: Boolean(opts.confirmDuplicates) });
    if (saved.error) {
      report.orgs.skipped++;
      const why = saved.error.message === "possible_duplicate"
        ? "looks like an organisation already in the portal (name, website, phone or email); check it, then re-run with --confirm-duplicates if it is different"
        : `not saved (${saved.error.code ?? "error"}: ${(saved.error.message ?? "").slice(0, 160)})`;
      report.problems.push(`${o.prospect_id}: ${why}`);
      continue;
    }
    const id = saved.data as string;
    const steps: [string, Record<string, unknown>][] = [
      ["set_external_ref", { p_kind: "organization", p_id: id, p_ref: o.external_ref }],
    ];
    if (o.business) steps.push(["set_organization_business", { p_org: id, p_business: o.business, p_status: "prospect", p_owner: opts.ownerId, p_notes: null }]);
    for (const [fn, args] of steps) {
      const r = await db.rpc(fn, args);
      if (r.error) report.problems.push(`${o.prospect_id}: ${fn} failed (${r.error.code ?? "error"}: ${(r.error.message ?? "").slice(0, 160)}); fix by hand`);
    }
    report.orgs.created++;
    orgIds.set(o.prospect_id, id);
  }

  const stateOf = new Map<string, string>();
  for (const p of plan.outreach) {
    for (const issue of p.issues) report.problems.push(`outreach ${p.prospect_id}: ${issue}`);
    if (p.issues.length) continue;
    for (const e of p.events) {
      if (!opts.apply) {
        report.events.created++;
        stateOf.set(p.prospect_id, e.event === "bounced" ? "bounced" : "sent");
        continue;
      }
      const r = await db.rpc("record_outreach_event", { p: e });
      if (r.error) {
        report.events.failed++;
        report.problems.push(`outreach ${p.prospect_id} (${e.event} ${e.message_id}): ${r.error.code ?? "error"}: ${(r.error.message ?? "").slice(0, 160)}`);
        continue;
      }
      const d = (r.data ?? {}) as Record<string, unknown>;
      const status = String(d.status);
      if (status === "created") report.events.created++;
      else if (status === "duplicate") report.events.duplicate++;
      else if (status === "unmatched") {
        report.events.unmatched++;
        report.problems.push(`outreach ${p.prospect_id} (${e.event}): no organisation matched; nothing recorded`);
      } else report.events.failed++;
      if (d.lead_created === true) report.leads_created++;
      if (status === "created" || status === "duplicate") stateOf.set(p.prospect_id, e.event === "bounced" ? "bounced" : stateOf.get(p.prospect_id) === "bounced" ? "bounced" : "sent");
    }
  }

  for (const o of plan.orgs) {
    for (const pid of [o.prospect_id, ...o.members]) {
      const orgId = orgIds.get(o.prospect_id) ?? null;
      const lead = opts.apply && orgId ? await db.leadByRef(o.external_ref) : null;
      report.writeback.push({ prospect_id: pid, portal_org_id: orgId, portal_lead_reference: lead?.reference ?? null,
        outreach_state: stateOf.get(pid) ?? "not_contacted" });
    }
  }
  return report;
}
