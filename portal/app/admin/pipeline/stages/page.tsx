import Link from "next/link";
import { PageHeader, Section } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { OPEN_STAGES, STAGES, stageLabel, stagePosition, stageRequirements } from "@/lib/pipeline/stages";
import { loadTransitions } from "../data";
import TransitionsEditor from "./transitions-editor";

/** Administrators only: which moves between the fixed stages are permitted. */
export default async function PipelineStagesPage() {
  const { supabase } = await requireBusinessDevelopment({ adminOnly: true });
  const [transitions, people] = await Promise.all([loadTransitions(supabase), loadTeam(supabase)]);
  const name = new Map(people.map((p) => [p.id, p.name]));
  const rows = transitions
    .slice()
    .sort((a, b) => stagePosition(a.from_stage) - stagePosition(b.from_stage) || stagePosition(a.to_stage) - stagePosition(b.to_stage))
    .map((t) => ({ ...t, updated_by_name: t.updated_by ? name.get(t.updated_by) ?? "A former team member" : null }));

  return (
    <div className="ux-page ux-leads">
      <Link href="/admin/pipeline" className="ux-back">← Sales pipeline</Link>
      <PageHeader
        eyebrow="Sales pipeline · administrators"
        title="Permitted moves"
        description="Choose which moves between pipeline stages staff may make. The stages themselves are fixed, and the rules below always apply."
      />

      <Section title="Fixed rules (cannot be changed)">
        <ul className="ux-plainlist">
          <li>There are exactly 12 stages; none can be added, removed, renamed or reordered.</li>
          <li>Nothing moves back to Opened, which is set only when an opportunity is created.</li>
          <li>Lost and Closed without decision are always possible from any open stage, with a reason.</li>
          <li>Won, Lost and Closed are final. Only an administrator can reopen, with a reason of at least 10 characters.</li>
          <li>Moving back to an earlier stage always needs a note.</li>
          <li>Each stage's requirements are checked by the database on every move:</li>
        </ul>
        <div>
          {STAGES.filter((s) => stageRequirements(s.value).length).map((s) => (
            <div key={s.value} className="ux-row ux-row--plain">
              <span className="ux-row-main">{s.label}<small>{stageRequirements(s.value).join("; ")}</small></span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Adjustable moves">
        <p className="ux-muted" style={{ margin: "0 0 12px", fontSize: 13 }}>
          Every change is recorded in the audit log. Switching a move off does not change opportunities already at a stage.
        </p>
        <TransitionsEditor rows={rows} fromStages={OPEN_STAGES.map((s) => ({ value: s.value, label: stageLabel(s.value) }))} />
      </Section>
    </div>
  );
}
