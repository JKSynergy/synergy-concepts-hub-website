// The "Activities and follow-ups" section on organisation, contact, lead and
// opportunity pages (decisions A12-A14). One entry per activity however many
// links it has; an organisation includes its contacts', leads' and opportunities'
// activities and those of organisations merged into it. Read as the signed-in
// user, so RLS applies.
import { Section } from "@/components/ux/primitives";
import type { createClient } from "@/lib/supabase/server";
import { loadPickers, loadTimeline, type Person, type TimelineKind } from "@/lib/activities/load";
import { dueState } from "@/lib/activities/dates";
import { ActivityTimeline } from "./timeline";
import { NewActivityButton, type Preset } from "./activity-forms";

type Supa = Awaited<ReturnType<typeof createClient>>;

export default async function ActivitySection({
  supabase, people, userId, kind, id, organisationId, preset, canAdd, note, title = "Activities and follow-ups",
}: {
  supabase: Supa;
  people: Person[];
  userId: string;
  kind: TimelineKind;
  id: string;
  /** The organisation new activities belong to (null for a lead without one). */
  organisationId: string | null;
  preset: Preset;
  /** False for archived or merged records: the history stays visible, nothing new is added. */
  canAdd: boolean;
  note?: string;
  title?: string;
}) {
  const now = new Date();
  const [rows, pickers] = await Promise.all([
    loadTimeline(supabase, people, kind, id),
    canAdd ? loadPickers(supabase, organisationId) : Promise.resolve(null),
  ]);
  // A lead without an organisation can still be picked on its own.
  if (pickers && !organisationId && kind === "sales_lead") {
    const { data: lead } = await supabase.from("sales_leads").select("id, reference, title").eq("id", id).single();
    if (lead && !pickers.leads.some((l) => l.id === id)) pickers.leads.unshift({ id, label: `${lead.reference} · ${lead.title}`, organization_id: null });
  }
  const overdue = rows.filter((a) => dueState(a.status, a.due_on, a.due_time, now) === "overdue").length;
  const planned = rows.filter((a) => a.status === "planned").length;
  const heading = `${title}${rows.length ? ` (${planned} planned${overdue ? `, ${overdue} overdue` : ""})` : ""}`;

  return (
    <Section title={heading} aside={canAdd && pickers ? (
      <span style={{ display: "inline-flex", gap: 8 }}>
        <NewActivityButton mode="completed" pickers={pickers} people={people} currentUserId={userId} preset={preset}
          trigger="Log activity" triggerClass="ux-textbtn ux-textbtn--strong" />
        <NewActivityButton mode="planned" pickers={pickers} people={people} currentUserId={userId} preset={preset}
          trigger="+ Plan follow-up" triggerClass="ux-textbtn ux-textbtn--strong" />
      </span>
    ) : undefined}>
      <ActivityTimeline rows={rows} now={now} showOrganisation={kind !== "organization"} hideLinks={[id]}
        empty={<p className="ux-muted" style={{ margin: 0 }}>No activities yet.{canAdd ? " Log a call, meeting, email or note, or plan the next follow-up." : ""}</p>} />
      {note ? <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>{note}</p> : null}
    </Section>
  );
}
