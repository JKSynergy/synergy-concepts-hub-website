# Client Acquisition: feeding prospects and outreach into the portal (plan)

Status: **decisions recorded 16 Dec 2026 (§7); built and rehearsed on DEV the same day** (see CLIENT-ACQUISITION-PROSPECT-IMPORT.md). Nothing has been imported into production.
Prepared 16 Dec 2026 from a read of the sheet, the outreach mailbox and migrations 052–071.

## 1. What exists today (checked)

### The sheet: "SCH Prospects 2027"

- 14 tabs: "How to use", "All prospects", and **12 sector tabs** (hotels, health, schools, real estate, churches,
  private companies, universities and colleges, NGOs, restaurants and venues, tours and travel, SACCOs and
  microfinance). The sector tabs repeat rows of "All prospects".
- **144 prospects**, ids `SCH-<SECTOR>-NNN` (HOT, HLT, SCL, RES, CHU, COM, UNI, NGO, VEN, TRV, SAC). All unique.
- 30 columns, the same in every tab: `prospect_id, organisation_name, sector, sub_type, size_indicator,
  location_area, city, website, facebook_url, instagram_url, tiktok_url, linkedin_url, x_url, youtube_url,
  public_email, public_phone, contact_page_url, website_quality, social_activity, video_use,
  online_presence_observations, fit_services, lead_brand, pitch_angle, priority, status, next_action, notes,
  sources, date_checked`.
- Things to fix before any import:
  - **Every row is still `status = New`**, and "How to use" still says "No prospect has been contacted". The
    outreach is not recorded in the sheet at all.
  - `public_email` and `public_phone` often hold several values in one cell (`a@x; b@x`, `0414… / 0772…`).
  - There are **no people's names**; every address is an organisation inbox.

### The outreach (synergycapturefilms@gmail.com, 15 and 16 Dec)

- **45 sent threads**, matching 11 hotels + 8 schools + 9 real estate + 17 health.
- **2 bounced**: Kampala Medical Chambers (address not found) and St Mary's Kitende (domain not found).
- **No prospect replies yet**; the inbox since 15 Dec holds only notifications.
- Not every email is the "free sample reel" pitch: the hotel email I read (Hotel Africana) asks for a meeting.
  The import should take each email's own subject, not assume one offer.
- Some recipients are **not the sheet's address**. Krish Group was emailed at a Gmail address. The Speke Group email
  went to Kabira Country Club's inbox and pitches three hotels, two of which are separate rows in the sheet
  (SCH-HOT-011, SCH-HOT-013). Others went to two named people
  ("Dr Kiiza and Dr Kyaligonza" at Namirembe Hillside).
- The emails are signed as different brands: the hotel email as founder of Synergy Concepts Hub, while sending from
  the Capture Films mailbox.

### The databases

- Live "Synergy Concepts Hub" (`unnwuiruhgmorwhkiugu`): migrations 051–071 applied (per the owner), sales and
  tender tables empty. **Organisations may already exist** there for current clients, so duplicate checks still
  matter.
- DEV (`outuocpsotiozkpyksex`): test data only. Every step below is rehearsed here first.

## 2. Where each item belongs

The rule the module already enforces: **an organisation is the research record; a lead is a decision to pursue
it; an activity is something that happened or is planned; an opportunity is real interest.** Research alone
should not create leads, or the Phase 7 funnel would count 144 "leads" nobody has worked.

### 2.1 Sheet row → `organizations` (all 144, through `save_organization`)

| Sheet column | Portal field | Notes |
|---|---|---|
| `organisation_name` | `name` | duplicate check by name and website domain (`find_organization_duplicates`) |
| `sector` | `sector` | see the sector table below |
| `sub_type` | `org_type` | |
| `size_indicator` | `description` (first paragraph) | no size field |
| `location_area`, `city` | `address` ("area, city"), `district` = city | |
| `website` | `website` | must start `http(s)://`; blank stays blank; unique per active domain |
| `facebook_url` … `youtube_url` | `social_links` `{facebook, instagram, tiktok, linkedin, x, youtube}` | |
| `public_email` | `public_email` = first valid address | the rest go into `description` |
| `public_phone` | `public_phone` = first number (40 chars max) | the rest go into `description` |
| `online_presence_observations`, `website_quality`, `social_activity`, `video_use`, `date_checked` | `description` | "Observed 15 Dec 2026: …" |
| `fit_services`, `pitch_angle` | `potential_needs` | |
| (fixed) | `lead_source = 'research'`, `lifecycle = 'prospect'` | |
| (fixed) | `research_status = 'researching'` | it was gathered by Claude from public pages; a person moves it to `verified` after checking |
| `lead_brand` | `organization_businesses` (`set_organization_business`, status `prospect`) | Concepts Hub → `concepts_hub`, Capture Films → `capture_films`, Creative Hub → `creative_hub` |
| `sources`, `contact_page_url`, `prospect_id` | `description` (last lines) | until a reference field exists (§4.1) |
| `priority` (1–5) | `description` ("Research priority 4/5") | leads have no priority field (§4.3) |

| Sheet sector | `sector` | `sub_sector` |
|---|---|---|
| Hotels & hospitality | `hospitality` | Hotels |
| Restaurants & event venues | `hospitality` | Restaurants and venues |
| Tours & travel | `hospitality` | Tours and travel |
| Hospitals & health | `healthcare` | |
| Schools | `education` | Schools |
| Private universities & colleges | `education` | Universities and colleges |
| Real estate | `real_estate` | |
| Churches & ministries | `religious` | |
| Private companies | `corporate` | |
| NGOs & foundations | `ngo` | |
| SACCOs & microfinance | `other` | SACCOs and microfinance (no finance sector exists, §4.5) |

### 2.2 People → `organization_contacts` (only where a name is known)

A contact needs a person's name, and the sheet has none. Organisation inboxes stay on the organisation
(`public_email`, `public_phone`); no "Reception" pseudo-contacts. Contacts are created only for named people,
such as the two doctors at Namirembe Hillside, or whoever replies:

- `consent_basis`: `published_business_contact`, or `provided_by_contact` once they write back;
- `source`: where the name came from (the page, or "replied to outreach on …").

### 2.3 Outreach → `sales_leads` (one per contacted prospect, through `save_sales_lead`)

A lead is created when a prospect is contacted: the 45 now, and later ones as they happen.

| Field | Value |
|---|---|
| `title` | "<Organisation>: <first line of pitch_angle, shortened>" (3–160 chars) |
| `source` | `direct_outreach`; `source_detail` = "Cold email, SCH Prospects 2027 (SCH-HOT-002), 15 Dec 2026" |
| `organization_id`, `contact_id` | the organisation; a contact only if named |
| businesses | the `lead_brand` business (one lead per organisation and business) |
| `owner_id` | the person who will follow up (owner to decide, §6) |
| `status` | `assessing` if sent; `awaiting_info` with note "Email bounced; find a working address" for the 2 bounces |
| `needs` | `fit_services` + `pitch_angle` |
| `info_origin` | `ai_suggested` (the module already has this value); `verified_at` stays empty until a person checks |
| `next_action`, `next_action_on` | "Follow up if no reply", 7 days after sending (23 Dec 2026 for most) |
| fit fields | left `unknown`; fit is a person's judgement after contact, not research |

The 99 prospects not yet contacted get no lead; they stay organisations with research status `researching`.

### 2.4 Emails → `activities` (through `save_activity`, which already allows past dates)

| Event | Activity | Links |
|---|---|---|
| Pitch sent | `kind = email`, `direction = outbound`, `status = completed`, `occurred_at` = the Gmail send time, `subject` = the email subject, `details` = the first lines and the Gmail link, `business` = the lead's business | the lead (and the named contact, if any) |
| Bounce | `kind = note`, `completed`, "Email to … bounced: address not found" | the lead |
| Follow-up due | `kind = task`, `status = planned`, `due_on` = sent + 7 days, `owner` = lead owner | the lead |
| Reply received | `kind = email`, `direction = inbound`, `completed`, `occurred_at` = the reply time, `details` = short summary + Gmail link | the lead + the replying contact (created) |
| After a reply | complete or cancel the follow-up task; a new planned task "Answer <name>" due the next working day | the lead |

Lead status after a reply is a person's decision, but the importer can suggest one:

- interested → stays `assessing`, and an admin converts it to an opportunity (conversion stays admin-only, as
  built);
- "not now" → `on_hold` with reason `timing`;
- "no / remove me" → `disqualified` with reason `no_need`, plus do-not-contact (§4.4);
- no reply after the second follow-up → `on_hold` with reason `unresponsive`.

Opportunities are **never** created by the import. They begin when a person converts an interested lead.

## 3. One-off import or ongoing sync?

**Recommendation: a one-off import for the backlog, then a narrow, audited feed for new outreach events. The
portal becomes the system of record and the sheet is frozen.**

| Option | Verdict |
|---|---|
| CSV upload screen in the portal | Fine for future research batches, but it can't carry Gmail history, and it is a new feature. Later, if needed. |
| **One-off import script** (like the Phase 7 DEV seed: signs in as a staff account, calls the portal's own RPCs, refuses to run twice) | **Do this for the 144 organisations, the 45 leads, the 45 sent emails, the 2 bounces and any replies so far.** Goes through every validation, duplicate check and audit log. Rehearsed on DEV and PGlite first. |
| Two-way sync with the sheet | No. Two places to edit means drift and conflicts, and the sheet is already out of date (all "New"). |
| Claude Duet reply-watch routines writing to the database directly (Supabase connector / SQL) | **No.** It would bypass RLS, the RPC checks and the audit trail, with a service-level credential. |
| **Reply-watch routines calling a small portal endpoint** | **Yes, as phase B.** `POST /api/integrations/outreach-events`, authenticated with its own secret and acting as a dedicated "Outreach integration" staff profile. It accepts only three event types (sent, bounced, replied) with a Gmail message id, and calls the same RPCs. It is idempotent, so a repeat is ignored, and every write is audited as that integration. |
| Portal reads Gmail itself (Google OAuth) | Later, if the routines prove unreliable. More setup and a Google verification process. |

During the gap before phase B is live, the reply-watch routines keep working as they do now. When a reply comes in,
a person logs it in the portal (Follow-ups → log an email), or it is included in the import if that runs later.

## 4. What the sheet or the module lacks

### 4.1 A stable external reference (needs a small migration)

There is nowhere to store `SCH-HOT-002` or a Gmail message id. Without one, re-running the import or receiving the
same reply twice cannot be detected safely.

- Proposed migration **073** (072 stays reserved for exchange rates): a nullable `external_ref TEXT` on
  `organizations`, `sales_leads` and `activities`.
- It is unique where set (`sheet:SCH-HOT-002`, `gmail:1a27bc8e0926f4fe`). It is set only by the import and the
  integration endpoint, and shown read-only.
- Additive only, with a rollback file, tests and the usual guarded DEV runner.
- Without it, a fallback is to write the portal references back into the sheet and keep Gmail ids in the
  activity text. That works for a one-off import, but the endpoint in phase B can't be reliably idempotent.

### 4.2 Sheet columns to add before the import (owner or Claude Duet, in the sheet)

- `contacted_email`: the address actually used (not always `public_email`).
- `outreach_sent_at` and `gmail_thread_id`.
- `outreach_state`: not contacted / sent / bounced / replied.
- `group_with`: for one email covering several rows, e.g. Speke Group → SCH-HOT-011 and SCH-HOT-013.
- After the import, `portal_org_ref` and `portal_lead_ref` (written back by the script), so the sheet points to
  the portal and can be frozen.

### 4.3 A priority for leads

The research priority (1–5) has nowhere to live except the text. Options:
- keep it in the text (no change);
- or add `priority` to leads in migration 073, so the qualification list can sort by it.

### 4.4 Do-not-contact

There is no "do not contact" flag on organisations or contacts. With cold email, a "please remove me" reply has to be
honoured everywhere, including future research batches. Until a field exists, the workaround is to set
`organization_businesses.relationship_status = 'not_a_fit'`, add a note, and disqualify the lead. A proper
`do_not_contact_at` with a reason (migration 073) is better. It matters under the Data Protection and Privacy Act
2019, which the contacts table already references.

### 4.5 Smaller gaps

- **No finance sector.** SACCOs and microfinance go to `other` with a sub-sector. Adding a `finance` sector is a
  one-line change to the check.
- **No group or parent organisation.** Speke Group and Imperial Group cover several hotels. Either import the group
  as one organisation and list the hotels in its description (recommended), or keep each hotel and note the
  group.
- **Sender versus brand.** Outreach goes out from the Capture Films mailbox, even when it is signed as Concepts Hub.
  The lead's business should follow the brand the email speaks for (`lead_brand`), not the mailbox.

## 5. Steps

1. **Tidy the sheet** (owner or Claude Duet): add the §4.2 columns, fill them for the 45 emails, mark the 2 bounces,
   and update "How to use".
2. **Decide** the questions in §6.
3. **Migration 073** (if approved): `external_ref`, optional lead `priority`, `do_not_contact`, optional `finance`
   sector. PGlite tests, DEV runner, owner approval, then production.
4. **Import script** `scripts/import-prospects-2027.mjs`:
   - reads a CSV export of "All prospects" plus an outreach CSV (one row per Gmail message: id, thread, prospect id,
     to, subject, sent time, state), produced from the mailbox;
   - dry-run first, with a report of what it would create, duplicates found, rows skipped and why;
   - signs in as a staff account, calls only the portal's RPCs, and refuses to create anything that already has
     the same `external_ref`;
   - writes the portal references back to a CSV for the sheet.
5. **Rehearse** on PGlite, then DEV (`outuocpsotiozkpyksex`), with a role check and a browser walkthrough of the
   Qualification, Follow-ups and Insights pages.
6. **Run on production**: the owner runs it, or authorises it explicitly. Take a snapshot first and compare
   afterwards. Freeze the sheet.
7. **Phase B**: the outreach-events endpoint, its tests and secret, then point the Claude Duet reply-watch routines
   at it instead of at the sheet.

Effort: step 3 about half a day, steps 4–5 about a day, step 7 about a day, all with tests.

## 6. Decisions needed from the owner

1. **Leads only for contacted prospects** (45 now), with the other 99 as organisations only? Recommended: yes.
2. **Lead owner:** who follows up each brand's leads (a staff profile is required)?
3. **Migration 073:** approve `external_ref` and `do_not_contact`; and is lead `priority` and a `finance` sector
   wanted?
4. **Groups:** import Speke Group and Imperial Group as one organisation each? Recommended: yes.
5. **Phase B:** build the endpoint for the reply-watch routines, or log replies by hand for now?

## 7. Owner's decisions (16 Dec 2026)

In JK's words: "1. yes, 2. Admin, 3. yes, 4. Yes, 5. Not by hand".

1. Leads are created only for contacted prospects (45 now). The other 99 are imported as organisations only.
2. The administrator owns and follows up every brand's leads and follow-up tasks.
3. Migration 073 is approved in full (confirmed the same day): `external_ref` on organisations, leads and
   activities; do-not-contact; a 1–5 `priority` on leads (from the sheet's research priority); and a `finance`
   sector for SACCOs and microfinance.
4. Speke Group and Imperial Group are each imported as one organisation, with their hotels listed in the
   description.
5. Replies are not logged by hand: build the outreach-events endpoint (phase B) for the reply-watch routines.
