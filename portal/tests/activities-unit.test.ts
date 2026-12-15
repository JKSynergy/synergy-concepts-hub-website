// Pure helpers for activities and follow-ups (Client Acquisition, Phase 4): the
// vocabulary matches migration 060, Kampala dates and due states (midnight and
// due-time boundaries), and the input validation the server actions run first.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACTIVITY_KINDS, ACTIVITY_STATUSES, DIRECTIONS, NOTICE_EVENTS, PRIORITIES } from "../lib/activities/vocab.ts";
import {
  addDays, dueMoment, dueState, formatDue, formatDueMoment, formatMoment, isoToKampalaLocal, kampalaLocalToIso, normaliseTime,
  todayInKampala,
} from "../lib/activities/dates.ts";
import {
  completionPayload, createPayload, parseNextActionFor, validateActivityCreate, validateActivityEdit, validateCompletion,
  validateLinks, validatePreferences, validateReason, validateReopen, validateReschedule,
} from "../lib/activities/validate.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const OPP = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";
const CONTACT = "44444444-4444-4444-8444-444444444444";
// 15 Dec 2026, 10:00 in Kampala (07:00 UTC).
const NOW = new Date("2026-12-15T07:00:00Z");
const TODAY = "2026-12-15";

test("vocabulary matches the CHECK constraints in migrations 060 and 061", () => {
  const m060 = readFileSync(new URL("../supabase/migrations/060_activities.sql", import.meta.url), "utf8");
  const m061 = readFileSync(new URL("../supabase/migrations/061_activity_notices.sql", import.meta.url), "utf8");
  const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
  assert.ok(m060.includes(`kind IN (${list(ACTIVITY_KINDS)})`));
  assert.ok(m060.includes(`status IN (${list(ACTIVITY_STATUSES)})`));
  assert.ok(m060.includes(`direction IN (${list(DIRECTIONS)})`));
  assert.ok(m060.includes(`priority IN (${list(PRIORITIES)})`) || m060.includes(`IN (${list(PRIORITIES)})`));
  assert.ok(m061.includes(`event IN (${list(NOTICE_EVENTS)})`));
});

test("Kampala today changes at 21:00 UTC (midnight in Kampala)", () => {
  assert.equal(todayInKampala(new Date("2026-12-15T20:59:59Z")), "2026-12-15");
  assert.equal(todayInKampala(new Date("2026-12-15T21:00:00Z")), "2026-12-16");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
});

test("local Kampala times become absolute moments with +03:00 and back", () => {
  assert.equal(kampalaLocalToIso("2026-12-15T14:30"), "2026-12-15T14:30:00+03:00");
  assert.equal(new Date(kampalaLocalToIso("2026-12-15T00:30")!).toISOString(), "2026-12-14T21:30:00.000Z");
  assert.equal(kampalaLocalToIso("15/12/2026 14:30"), null);
  assert.equal(kampalaLocalToIso(""), null);
  assert.equal(isoToKampalaLocal("2026-12-14T21:30:00Z"), "2026-12-15T00:30");
  assert.equal(isoToKampalaLocal(null), "");
  assert.equal(normaliseTime("09:30:00"), "09:30");
  assert.equal(normaliseTime("24:00"), null);
  assert.equal(normaliseTime("9:30"), null);
  assert.equal(formatMoment("2026-12-14T21:30:00Z"), "15 Dec 2026, 00:30");
  assert.equal(formatDue("2026-12-20"), "20 Dec 2026");
  assert.equal(formatDue("2026-12-20", "09:30:00"), "20 Dec 2026, 09:30");
});

test("due states: overdue after the due moment; today until then; end of day when no time", () => {
  assert.equal(dueMoment("2026-12-15", null)!.toISOString(), "2026-12-15T20:59:59.000Z");
  assert.equal(dueMoment("2026-12-15", "09:30")!.toISOString(), "2026-12-15T06:30:00.000Z");
  // 10:00 Kampala.
  assert.equal(dueState("planned", "2026-12-15", null, NOW), "today");
  assert.equal(dueState("planned", "2026-12-15", "09:30", NOW), "overdue", "09:30 has passed");
  assert.equal(dueState("planned", "2026-12-15", "10:30", NOW), "today");
  assert.equal(dueState("planned", "2026-12-14", null, NOW), "overdue");
  assert.equal(dueState("planned", "2026-12-16", null, NOW), "upcoming");
  // Last second of the day, then midnight.
  assert.equal(dueState("planned", "2026-12-15", null, new Date("2026-12-15T20:59:58Z")), "today");
  assert.equal(dueState("planned", "2026-12-15", null, new Date("2026-12-15T21:00:00Z")), "overdue");
  assert.equal(dueState("planned", "2026-12-16", null, new Date("2026-12-15T21:00:00Z")), "today");
  // Only planned follow-ups have a due state.
  assert.equal(dueState("completed", "2026-12-14", null, NOW), null);
  assert.equal(dueState("cancelled", "2026-12-14", null, NOW), null);
  assert.equal(dueState("planned", null, null, NOW), null);
});

test("create: a planned follow-up needs a due date today or later, and a time not already passed", () => {
  const base = { status: "planned", kind: "call", subject: "Call the GM", organization_id: ORG };
  const ok = validateActivityCreate({ ...base, due_on: TODAY, due_time: "11:00" }, TODAY, NOW);
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual([ok.value.due_on, ok.value.due_time, ok.value.priority, ok.value.occurred_at], [TODAY, "11:00", "normal", null]);
  const err = (r: ReturnType<typeof validateActivityCreate>) => (r.ok ? "" : r.errors.join(" "));
  assert.match(err(validateActivityCreate(base, TODAY, NOW)), /Choose when the follow-up is due/);
  assert.match(err(validateActivityCreate({ ...base, due_on: "2026-12-14" }, TODAY, NOW)), /cannot be due in the past/);
  assert.match(err(validateActivityCreate({ ...base, due_on: TODAY, due_time: "09:00" }, TODAY, NOW)), /already passed/);
  assert.match(err(validateActivityCreate({ ...base, due_on: "15/12/2026" }, TODAY, NOW)), /Due date must be a date/);
  assert.match(err(validateActivityCreate({ ...base, due_on: TODAY, due_time: "9am" }, TODAY, NOW)), /time such as 09:30/);
  assert.match(err(validateActivityCreate({ ...base, kind: "note", due_on: TODAY }, TODAY, NOW)), /A note records/);
});

test("create: logged activities need an outcome for calls and meetings and cannot be in the future", () => {
  const base = { status: "completed", subject: "Spoke with the GM", organization_id: ORG };
  const err = (r: ReturnType<typeof validateActivityCreate>) => (r.ok ? "" : r.errors.join(" "));
  assert.match(err(validateActivityCreate({ ...base, kind: "call" }, TODAY, NOW)), /Record the outcome/);
  assert.match(err(validateActivityCreate({ ...base, kind: "meeting", outcome: "x" }, TODAY, NOW)), /Record the outcome/);
  assert.ok(validateActivityCreate({ ...base, kind: "email" }, TODAY, NOW).ok, "emails do not need an outcome");
  assert.match(err(validateActivityCreate({ ...base, kind: "note", occurred_at: "2026-12-15T10:05" }, TODAY, NOW)), /future/);
  const past = validateActivityCreate({ ...base, kind: "call", outcome: "Interested", occurred_at: "2026-12-15T09:00", direction: "inbound" }, TODAY, NOW);
  assert.ok(past.ok);
  if (past.ok) assert.equal(past.value.occurred_at, "2026-12-15T09:00:00+03:00");
  assert.match(err(validateActivityCreate({ ...base, kind: "task", direction: "outbound" }, TODAY, NOW)), /calls and emails only/);
  assert.match(err(validateActivityCreate({ ...base, kind: "meeting", outcome: "Agreed",
    starts_at: "2026-12-15T09:00", ends_at: "2026-12-15T08:00" }, TODAY, NOW)), /end after it starts/);
});

test("create: subject, kind, organisation or lead, business, owner and links are checked", () => {
  const err = (raw: Record<string, unknown>) => { const r = validateActivityCreate(raw, TODAY, NOW); return r.ok ? "" : r.errors.join(" "); };
  assert.match(err({ status: "completed", kind: "note", subject: "Hi", organization_id: ORG }), /few words/);
  assert.match(err({ status: "completed", kind: "visit", subject: "Site visit", organization_id: ORG }), /kind of activity/);
  assert.match(err({ status: "done", kind: "note", subject: "Site visit", organization_id: ORG }), /plan or something that happened/);
  assert.match(err({ status: "completed", kind: "note", subject: "Floating note" }), /Choose the organisation, or the lead/);
  assert.equal(err({ status: "completed", kind: "note", subject: "Walk-in note", leads: [LEAD] }), "", "a lead alone is enough");
  assert.match(err({ status: "completed", kind: "note", subject: "Note", organization_id: ORG, business: "bakery" }), /Synergy business/);
  assert.match(err({ status: "completed", kind: "note", subject: "Note", organization_id: "nope" }), /valid organisation/);
  assert.match(err({ status: "completed", kind: "note", subject: "Note", organization_id: ORG, contacts: ["x"] }), /valid contact/);
  const many = Array.from({ length: 21 }, (_, i) => `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`);
  assert.match(err({ status: "completed", kind: "note", subject: "Note", organization_id: ORG, contacts: many }), /at most 20/);
  const links = validateLinks({ contacts: [CONTACT, CONTACT, ""], opportunities: OPP });
  assert.deepEqual(links, { ok: true, value: { contacts: [CONTACT], leads: [], opportunities: [OPP] } });
});

test("A8: next action only for a planned follow-up and only on a linked lead or opportunity", () => {
  const e: string[] = [];
  assert.deepEqual(parseNextActionFor(`opportunity:${OPP}`, e), { opportunity_id: OPP });
  assert.deepEqual(parseNextActionFor({ sales_lead_id: LEAD }, e), { sales_lead_id: LEAD });
  assert.equal(parseNextActionFor("", e), null);
  assert.equal(e.length, 0);
  parseNextActionFor({ sales_lead_id: LEAD, opportunity_id: OPP }, e);
  parseNextActionFor("project:abc", e);
  assert.equal(e.length, 2);
  const base = { status: "planned", kind: "task", subject: "Send quote", organization_id: ORG, due_on: "2026-12-20" };
  assert.ok(validateActivityCreate({ ...base, opportunities: [OPP], next_action_for: `opportunity:${OPP}` }, TODAY, NOW).ok);
  const unlinked = validateActivityCreate({ ...base, next_action_for: `opportunity:${OPP}` }, TODAY, NOW);
  assert.ok(!unlinked.ok && /linked to this follow-up/.test(unlinked.errors.join(" ")));
  const logged = validateActivityCreate({ ...base, status: "completed", opportunities: [OPP], next_action_for: `opportunity:${OPP}` }, TODAY, NOW);
  assert.ok(!logged.ok && /Only a planned follow-up/.test(logged.errors.join(" ")));
});

test("createPayload drops empty values so database defaults apply", () => {
  const r = validateActivityCreate({ status: "planned", kind: "task", subject: "Send outline", organization_id: ORG, due_on: "2026-12-20" }, TODAY, NOW);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(createPayload(r.value), {
    status: "planned", kind: "task", subject: "Send outline", priority: "normal", organization_id: ORG, due_on: "2026-12-20",
  });
});

test("edit: only detail keys; outcome only on completed; direction rules", () => {
  const planned = { kind: "call", status: "planned" };
  assert.deepEqual(validateActivityEdit({ subject: " Call the GM again ", priority: "high" }, planned, NOW),
    { ok: true, value: { subject: "Call the GM again", priority: "high" } });
  const err = (raw: Record<string, unknown>, cur = planned) => { const r = validateActivityEdit(raw, cur, NOW); return r.ok ? "" : r.errors.join(" "); };
  assert.match(err({ due_on: "2026-12-20" }), /reschedule/);
  assert.match(err({ status: "completed" }), /complete/);
  assert.match(err({ owner_id: ORG }), /hand over/);
  assert.match(err({ outcome: "Done" }), /belong to a completed activity/);
  assert.match(err({ outcome: "" }, { kind: "meeting", status: "completed" }), /Record the outcome/);
  assert.match(err({ direction: "outbound" }, { kind: "task", status: "planned" }), /calls and emails only/);
  assert.equal(err({ direction: "" }, { kind: "task", status: "planned" }), "");
  assert.match(err({ occurred_at: "2026-12-16T09:00" }, { kind: "note", status: "completed" }), /future/);
});

test("reschedule, reopen and reasons", () => {
  assert.deepEqual(validateReschedule({ due_on: "2026-12-18", due_time: "", note: " Asked for Friday " }, TODAY, NOW),
    { ok: true, value: { due_on: "2026-12-18", due_time: null, note: "Asked for Friday" } });
  assert.ok(!validateReschedule({ due_on: "2026-12-14" }, TODAY, NOW).ok);
  assert.ok(!validateReschedule({}, TODAY, NOW).ok);
  assert.ok(!validateReopen({ due_on: "2026-12-18", reason: "too short" }, TODAY, NOW).ok);
  assert.ok(validateReopen({ due_on: "2026-12-18", reason: "They did not call back" }, TODAY, NOW).ok);
  assert.ok(!validateReopen({ due_on: "2026-12-01", reason: "They did not call back" }, TODAY, NOW).ok);
  assert.ok(!validateReason("no", 5, "Say why").ok);
  assert.deepEqual(validateReason("  Not needed  ", 5, "Say why"), { ok: true, value: "Not needed" });
});

test("complete: outcome rules, the optional next follow-up and its next-action option", () => {
  const call = { kind: "call" };
  assert.ok(!validateCompletion({}, call, TODAY, NOW).ok);
  assert.ok(validateCompletion({}, { kind: "task" }, TODAY, NOW).ok);
  const r = validateCompletion({ outcome: "Agreed to meet", next: { subject: "Send the outline", due_on: "2026-12-18" },
    next_action_for: `opportunity:${OPP}` }, call, TODAY, NOW);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(completionPayload(r.value), {
    outcome: "Agreed to meet",
    next: { subject: "Send the outline", kind: "task", due_on: "2026-12-18", priority: "normal", next_action_for: { opportunity_id: OPP } },
  });
  const err = (raw: Record<string, unknown>) => { const x = validateCompletion(raw, call, TODAY, NOW); return x.ok ? "" : x.errors.join(" "); };
  assert.match(err({ outcome: "Fine", next: { subject: "Next", due_on: "2026-12-01" } }), /past/);
  assert.match(err({ outcome: "Fine", next: { subject: "Next", kind: "note", due_on: "2026-12-18" } }), /kind of the next/);
  assert.match(err({ outcome: "Fine", next_action_for: `opportunity:${OPP}` }), /Plan the next follow-up/);
  assert.match(err({ outcome: "Fine", occurred_at: "2026-12-15T11:00" }), /future/);
  assert.equal(err({ outcome: "Fine", next: { subject: "", due_on: "" } }), "", "an empty next section is ignored");
});

test("notification preferences accept booleans and form values only", () => {
  assert.deepEqual(validatePreferences({ notify_assigned: true, notify_rescheduled: "off", other: 1 }),
    { ok: true, value: { notify_assigned: true, notify_rescheduled: false } });
  assert.ok(!validatePreferences({ notify_completed: "maybe" }).ok);
});

test("history due moments: end of day without a time, the time otherwise (Kampala)", () => {
  assert.equal(formatDueMoment("2026-12-17T20:59:59Z"), "17 Dec 2026 (end of day)");
  assert.equal(formatDueMoment("2026-12-17T23:59:59+03:00"), "17 Dec 2026 (end of day)");
  assert.match(formatDueMoment("2026-12-18T07:00:00Z"), /^18 Dec 2026, 10:00$/);
  assert.equal(formatDueMoment(null), "");
});

test("list cells use the RPC's columns: a timed follow-up turns overdue at its time; last interaction has a subject", async () => {
  const { followUpCell, lastCell } = await import("../lib/activities/load.ts");
  const base = {
    record_id: "r", next_activity_id: "n", next_subject: "Call the GM", next_due_at: "2026-12-16T07:00:00Z", next_due_on: "2026-12-16",
    next_owner: null, open_count: 2, overdue_count: 0, next_due_time: "10:00",
    last_activity_id: "l", last_kind: "call", last_occurred_at: "2026-12-15T09:30:00Z", last_subject: "Introductory call",
  };
  // 09:59 and 10:01 Kampala on the due day.
  assert.equal(followUpCell(base, new Date("2026-12-16T06:59:00Z"))?.state, "today");
  assert.equal(followUpCell(base, new Date("2026-12-16T07:01:00Z"))?.state, "overdue");
  assert.equal(followUpCell(base, new Date("2026-12-16T06:59:00Z"))?.due, "16 Dec 2026, 10:00");
  assert.equal(followUpCell(base)?.open, 2);
  const last = lastCell(base);
  assert.equal(last?.subject, "Introductory call");
  assert.match(last?.at ?? "", /^15 Dec 2026, 12:30$/);
  assert.equal(lastCell({ ...base, last_activity_id: null }), null);
  assert.equal(followUpCell({ ...base, next_activity_id: null }), null);
});
