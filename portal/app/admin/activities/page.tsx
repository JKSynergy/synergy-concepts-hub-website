import Link from "next/link";
import { EmptyState, PageHeader, Section } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { BUSINESS_UNITS, isBusinessCode } from "@/lib/business-units";
import { dueState, formatMoment, todayInKampala } from "@/lib/activities/dates";
import { loadActivities, loadPickers, type ActivityRow } from "@/lib/activities/load";
import { ACTIVITY_KINDS, KIND_LABELS, NOTICE_LABELS, PREFERENCE_KEYS, isKind, type NoticeEvent, type PreferenceKey } from "@/lib/activities/vocab";
import { isUuid } from "@/lib/organisations/validate";
import { ActivityTimeline } from "./timeline";
import { MarkNoticesReadButton, NewActivityButton, PreferencesForm } from "./activity-forms";

const VIEWS = [
  { id: "mine", label: "My follow-ups" },
  { id: "logged", label: "My activities" },
  { id: "team", label: "Team follow-ups" },
  { id: "done", label: "Completed and cancelled" },
  { id: "notices", label: "Notices" },
] as const;
type View = (typeof VIEWS)[number]["id"];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function ActivitiesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const sp = await searchParams;
  const view = (VIEWS.some((v) => v.id === one(sp.view)) ? one(sp.view) : "mine") as View;
  const f = {
    owner: isUuid(one(sp.owner)) ? one(sp.owner) : "",
    business: isBusinessCode(one(sp.business)) ? one(sp.business) : "",
    kind: isKind(one(sp.kind)) ? one(sp.kind) : "",
    due: ["overdue", "today", "upcoming"].includes(one(sp.due)) ? one(sp.due) : "",
    q: one(sp.q).trim().slice(0, 100).toLowerCase(),
  };
  const now = new Date();
  const today = todayInKampala(now);
  const people = await loadTeam(supabase);
  const pickers = await loadPickers(supabase);

  const [mineDue, { count: unread }] = await Promise.all([
    supabase.from("activities").select("id", { count: "exact", head: true }).eq("owner_id", user.id).eq("status", "planned").is("archived_at", null).lte("due_on", today),
    supabase.from("activity_notices").select("id", { count: "exact", head: true }).is("read_at", null),
  ]);

  let rows: ActivityRow[] = [];
  if (view === "mine") rows = await loadActivities(supabase, people, { owner: user.id, status: ["planned"], order: "due" });
  if (view === "logged") rows = await loadActivities(supabase, people, { createdOrOwnedBy: user.id, status: ["completed"], limit: 200 });
  if (view === "team") rows = await loadActivities(supabase, people, { status: ["planned"], order: "due", limit: 1000 });
  if (view === "done") rows = await loadActivities(supabase, people, { status: ["completed", "cancelled"], limit: 300 });
  if (view === "logged" || view === "done") {
    rows.sort((a, b) => Date.parse(b.occurred_at ?? b.cancelled_at ?? b.created_at) - Date.parse(a.occurred_at ?? a.cancelled_at ?? a.created_at));
  }
  const filtered = rows.filter((a) =>
    (!f.owner || a.owner_id === f.owner) && (!f.business || a.business === f.business) && (!f.kind || a.kind === f.kind) &&
    (!f.due || dueState(a.status, a.due_on, a.due_time, now) === f.due) &&
    (!f.q || [a.subject, a.reference, a.organisation ?? "", ...a.links.map((l) => l.label)].join(" ").toLowerCase().includes(f.q)));

  const href = (v: View) => `/admin/activities${v === "mine" ? "" : `?view=${v}`}`;
  const groups = view === "mine"
    ? (["overdue", "today", "upcoming"] as const).map((s) => ({ s, rows: filtered.filter((a) => dueState(a.status, a.due_on, a.due_time, now) === s) }))
    : [];

  return (
    <div className="ux-page ux-page--wide ux-leads">
      <PageHeader
        eyebrow="Business development"
        title="Follow-ups"
        description="Calls, meetings, emails and notes with prospects and clients, and the follow-ups planned next. Due today and overdue are in Kampala time."
        actions={
          <>
            <NewActivityButton mode="completed" pickers={pickers} people={people} currentUserId={user.id} />
            <NewActivityButton mode="planned" pickers={pickers} people={people} currentUserId={user.id} />
          </>
        }
      />

      <nav className="ux-statustabs" aria-label="Follow-up views">
        {VIEWS.map((v) => (
          <Link key={v.id} href={href(v.id)} aria-current={view === v.id ? "page" : undefined}
            style={{ padding: "0 0 10px", fontSize: 14, color: view === v.id ? "var(--ux-ink)" : "var(--ux-muted)", fontWeight: view === v.id ? 600 : 400,
              boxShadow: view === v.id ? "inset 0 -2px 0 var(--ux-orange)" : undefined, whiteSpace: "nowrap" }}>
            {v.label}
            {v.id === "mine" && (mineDue.count ?? 0) > 0 ? <><span className="ux-count" aria-hidden="true">{mineDue.count}</span><span className="ux-visually-hidden">, {mineDue.count} due today or overdue</span></> : null}
            {v.id === "notices" && (unread ?? 0) > 0 ? <><span className="ux-count" aria-hidden="true">{unread} new</span><span className="ux-visually-hidden">, {unread} unread</span></> : null}
          </Link>
        ))}
      </nav>

      {view === "notices" ? (
        <Notices userId={user.id} people={people} />
      ) : (
        <>
          <form className="ux-activity-filters" method="get" action="/admin/activities">
            {view !== "mine" ? <input type="hidden" name="view" value={view} /> : null}
            <input type="search" name="q" className="ux-input ux-search" placeholder="Search subject, reference, organisation" defaultValue={f.q} aria-label="Search" />
            {view === "team" || view === "done" ? (
              <select name="owner" className="ux-input ux-select" defaultValue={f.owner} aria-label="Owner">
                <option value="">All owners</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            ) : null}
            <select name="business" className="ux-input ux-select" defaultValue={f.business} aria-label="Business">
              <option value="">All businesses</option>
              {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
            </select>
            <select name="kind" className="ux-input ux-select" defaultValue={f.kind} aria-label="Kind">
              <option value="">All kinds</option>
              {ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
            {view === "team" ? (
              <select name="due" className="ux-input ux-select" defaultValue={f.due} aria-label="Due">
                <option value="">Any due date</option>
                <option value="overdue">Overdue</option>
                <option value="today">Due today</option>
                <option value="upcoming">Upcoming</option>
              </select>
            ) : null}
            <button type="submit" className="ux-btn ux-btn--secondary ux-btn--sm">Filter</button>
            {f.q || f.owner || f.business || f.kind || f.due ? <Link href={href(view)} className="ux-textbtn">Clear</Link> : null}
          </form>

          {view === "mine" ? (
            filtered.length === 0 ? (
              <EmptyState title="No follow-ups waiting for you">Plan one here or from an organisation, lead or opportunity.</EmptyState>
            ) : groups.map((g) => g.rows.length ? (
              <Section key={g.s} title={`${g.s === "overdue" ? "Overdue" : g.s === "today" ? "Due today" : "Upcoming"} (${g.rows.length})`}>
                <ActivityTimeline rows={g.rows} now={now} showOrganisation />
              </Section>
            ) : null)
          ) : (
            <Section title={`${VIEWS.find((v) => v.id === view)!.label} (${filtered.length})`}>
              <ActivityTimeline rows={filtered} now={now} showOrganisation
                empty={<EmptyState title="Nothing to show">{rows.length ? "No activities match these filters." : "No activities recorded yet."}</EmptyState>} />
              {view === "team" ? (
                <p className="ux-muted" style={{ fontSize: 12, marginTop: 8 }}>
                  Everyone in the team can see these. {isAdmin ? "Administrators can reassign any follow-up." : "Only the owner or an administrator can complete, reschedule or hand one over."}
                </p>
              ) : null}
            </Section>
          )}
        </>
      )}
    </div>
  );
}

async function Notices({ userId, people }: { userId: string; people: { id: string; name: string }[] }) {
  const { supabase } = await requireBusinessDevelopment();
  const [{ data: notices }, { data: pref }] = await Promise.all([
    supabase.from("activity_notices").select("id, activity_id, event, actor_id, read_at, created_at").eq("recipient_id", userId)
      .order("created_at", { ascending: false }).limit(100),
    supabase.from("staff_notification_preferences").select("*").eq("user_id", userId).maybeSingle(),
  ]);
  const list = notices ?? [];
  const actIds = [...new Set(list.map((n) => n.activity_id))];
  const { data: acts } = actIds.length
    ? await supabase.from("activities").select("id, reference, subject").in("id", actIds)
    : { data: [] as { id: string; reference: string; subject: string }[] };
  const act = new Map((acts ?? []).map((a) => [a.id, a]));
  const name = new Map(people.map((p) => [p.id, p.name]));
  const unread = list.filter((n) => !n.read_at).map((n) => n.id as string);
  const prefs = Object.fromEntries(PREFERENCE_KEYS.map((k) => [k, pref ? Boolean(pref[k]) : true])) as Record<PreferenceKey, boolean>;

  return (
    <>
      <Section title="Notices" aside={unread.length ? <MarkNoticesReadButton /> : undefined}>
        {list.length === 0 ? <EmptyState title="No notices">You are told here when someone else assigns, reschedules, completes, cancels or reopens your follow-ups.</EmptyState> : (
          <div>
            {list.map((n) => {
              const a = act.get(n.activity_id);
              return (
                <div key={n.id} className="ux-row ux-row--plain" style={{ fontWeight: n.read_at ? 400 : 600 }}>
                  <span className="ux-row-main">
                    {name.get(n.actor_id) ?? "A team member"} {NOTICE_LABELS[n.event as NoticeEvent] ?? n.event}{" "}
                    {a ? <Link href={`/admin/activities/${a.id}`}>{a.reference} · {a.subject}</Link> : "a follow-up"}
                    <small>{n.read_at ? "Read" : "New"}</small>
                  </span>
                  <span className="ux-row-end ux-muted">
                    {formatMoment(n.created_at)}
                    {!n.read_at ? <> <MarkNoticesReadButton ids={[n.id]} label="Mark read" /></> : null}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Section>
      <Section title="Notify me when">
        <PreferencesForm value={prefs} />
      </Section>
    </>
  );
}
