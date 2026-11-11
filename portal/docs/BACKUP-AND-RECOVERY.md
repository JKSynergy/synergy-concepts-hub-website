# SCH Portal — Backup and Recovery

Status: **DRAFT, not approved.** Values marked **[DECIDE]** need the owner's approval.
As of 20 Oct 2026, no production backup has been taken with this procedure and no restore of production data has ever been tested.

Production project: `unnwuiruhgmorwhkiugu` (eu-north-1). On 20 Oct 2026 it was on the **Free plan**, with **no scheduled backups** and **no point-in-time recovery**, so this manual procedure is currently the only backup. Re-check this whenever the plan changes.

## 1. What a backup contains

The backup is taken with `backup-production.ps1` (in `E:\SYSTEMS AND WEBSITES\Backups\scripts`). It runs the three commands from Supabase's [backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) and then downloads the Storage files.

What each part covers was checked against the Supabase CLI 2.121.0 source (`pg-dump.env.ts`, `pg-dump.scripts.ts`) and by running the CLI's own dump scripts on a local copy of the schema.

### 1.1 Application schema and data — included
| File | Contains | Does not contain |
| --- | --- | --- |
| `schema.sql` | Everything in `public`: tables, views, functions, triggers on public tables, RLS policies, grants. At migration 038 the repository defines **49 tables, 17 views and 146 functions**. | Every managed schema: `auth`, `storage`, `vault`, `realtime`, `extensions`, `supabase_migrations`, `cron`, `net`, and others. Objects *we* created inside those schemas are left out too (see 1.2). |
| `data.sql` | One `COPY` block per table, with rows from `public` and also from `auth`, `storage` and other schemas not excluded. | `vault`, `supabase_migrations`, `realtime`, `extensions` and the platform's own migration tables. |
| `roles.sql` | Custom database roles and their settings. | Role passwords (`--no-role-passwords`), and the reserved Supabase roles. |

### 1.2 Authentication — rows included, restore has limits
`data.sql` **does** contain the `auth` rows: `auth.users` (including password hashes), `auth.identities`, `auth.sessions`, `auth.refresh_tokens` and the other auth tables. This makes the backup highly sensitive.

Limits on restoring it:
- **The `on_auth_user_created` trigger on `auth.users` is not in `schema.sql`**, because the `auth` schema is excluded. Without it, a new sign-up gets no `profiles` row. It must be re-created from migration 001 after restoring. The offline restore drill (§7) confirmed both the gap and the fix.
- A new project has its own JWT secret and keys, so existing logins and refresh tokens should be treated as invalid. Users sign in again. Their passwords should keep working because the hashes are restored, but this is **not yet verified**.
- `data.sql` lists columns for each auth table. A target project on a different Auth version may reject them; Supabase manages that schema. **Not verified.**
- Auth settings are not in the database: providers, redirect URLs, SMTP, email templates and rate limits. They must be recorded separately and re-entered.

### 1.3 Storage — metadata in the dump, files downloaded separately
- **Bucket definitions and object metadata** are rows in `storage.buckets` and `storage.objects`, so they are in `data.sql`.
- **Files** are not in any dump. The script downloads every object from every bucket, and **fails** if `agreement-documents`, `deliverables` or `finance-docs` is missing.
  - `storage/storage-index.json` records each object's original key, local file, size, content type and SHA-256, plus each bucket's settings (public, size limit, MIME types).
  - **Restore from the index, not from the folder names.** Names that are unsafe on Windows, or that differ only in letter case, are stored under `_encoded/` or `_collisions/`.
  - A key with a `.` or `..` path segment cannot be fetched safely by URL. It is reported as a failure and must be downloaded by hand.
- No policies on `storage.objects` exist in the repository, and the dashboard shows 0 policies per bucket. If any are added later, they are **not** in `schema.sql`; re-create them from their migration.

### 1.4 Not exported — must be kept or re-entered separately
| Item | Where it lives | Recovery |
| --- | --- | --- |
| **Vault secrets** (provider API tokens behind `provider_accounts.credential_reference`) | `vault.secrets`, excluded by the CLI | Re-enter each provider token through the portal after a restore |
| Supabase migration history | `supabase_migrations` (production records only 001–025) | Not needed to run the app. Record which migrations are applied (see the comparison in `verification.json`) |
| Auth settings, API keys, JWT secret | Supabase dashboard | Private settings note **[DECIDE where]** |
| Portal environment variables: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `EMAIL_FROM`, `PAYSTACK_*`, `CRON_SECRET`, etc. | Vercel | Values in a password manager **[DECIDE]**. A new project means new Supabase URL and keys. |
| Extensions, webhooks, Realtime publications | Supabase project settings | The portal uses `uuid-ossp`, which Supabase enables by default. It uses no Realtime, Edge Functions or cron. |
| Code and migrations | GitHub | Git |

**A backup made this way is therefore never a full-restoration backup.** Its `BACKUP-STATUS.txt` says so and lists these gaps.

## 2. Policy — **[DECIDE]** every value
| Item | Proposed | Approved |
| --- | --- | --- |
| Owner (backups and restore tests) | Portal owner (name to be filled in) | [DECIDE] |
| Frequency | Before every production migration, and at least weekly | [DECIDE] |
| Retention | Keep the last 4 weekly and last 3 monthly archives | [DECIDE] |
| Location | Encrypted archive on this computer plus one off-machine copy | [DECIDE] |
| Encryption | 7-Zip AES-256 with file names hidden; passphrase in a password manager | [DECIDE] |
| Recovery point objective (maximum data loss) | not agreed | [DECIDE] |
| Recovery time objective (maximum downtime) | not agreed | [DECIDE] |
| Restore test | After the first backup, then quarterly | [DECIDE] |
| Old 2 Oct 2026 dump | Keep unchanged until a new backup is verified, then decide | [DECIDE] |

## 3. Taking a backup

**Prerequisites:**
- Supabase CLI **2.121.0**. The script stops on any other version unless it is run with `-AllowOtherCliVersion`.
- Docker Desktop, running. The CLI runs `pg_dump` 17 inside Docker.
- Node.js 18 or later, and 7-Zip.
- The production database password and the `service_role` key.

**Command (PowerShell):**
```powershell
powershell -ExecutionPolicy Bypass -File "E:\SYSTEMS AND WEBSITES\Backups\scripts\backup-production.ps1"
```

What it does, in order:
1. **Checks the tools and creates the backup folder.** It checks the tools before anything touches production, then creates `Backups\prod-<UTC time>` and restricts it to your Windows account.
2. **Reads the connection string.** Paste the Session pooler connection string **with `[YOUR-PASSWORD]` still in it**. The script rejects a string that holds a password, points at another project, or uses the transaction pooler (port 6543).
3. **Reads the password, checks it reaches the CLI, then dumps the database.**
   - The password is typed at a hidden prompt. It is refused if it contains a control character (Ctrl+V in a console without paste support inserts one) or starts or ends with a space.
   - It is passed to the CLI only through `PGPASSWORD`. With a password-free `--db-url`, CLI 2.121.0 uses `PGPASSWORD`; `--password` and `SUPABASE_DB_PASSWORD` are **ignored** for `--db-url` (verified at runtime, §7).
   - For the dump only, `PGSERVICE` and `PGSERVICEFILE` are cleared and `PGPASSFILE` points at a missing file, so a service file or an old `pgpass.conf` cannot replace the typed password.
   - **Offline preflight:** a `--dry-run` (which never connects) is checked in memory to confirm the CLI would use exactly the typed password, the `postgres.<ref>` user and the pooler host. Otherwise the script stops before contacting production.
   - On failure the script explains the error and makes **one attempt only**. Supabase temporarily bans an IP after repeated failed logins.
   - Afterwards `PGPASSWORD` is removed and the other variables are restored.
   - The three commands run with `--workdir` pinned to the backup folder, so no `supabase/config.toml` or `.env` from elsewhere is picked up.
   - The data dump also excludes `storage.buckets_vectors` and `storage.vector_indexes`, as the Supabase guide does.
4. **Verifies the dump's structure** (`verification.json`). It fails on a missing or empty file, missing start or end markers, a cut-off `COPY` block, any public table without data, missing `auth.users`/`auth.identities`/`storage.buckets`/`storage.objects` sections, any Vault or migration-history rows, or a format other than 2.121.0's. It also lists every table, view and function that differs from the repository at migration 038; this is evidence for the migration gate.
5. **Downloads Storage.** The `service_role` key is typed at a hidden prompt and passed through an environment variable. It retries temporary errors, checks every file's size against the listing, and never overwrites anything.
6. **Writes `manifest.csv` and `BACKUP-STATUS.txt`.** The manifest holds the size and SHA-256 of every file. The status file is labelled **VERIFIED PARTIAL BACKUP** or **INCOMPLETE**.
7. **Encrypts and tests the archive.** 7-Zip asks for the passphrase itself (it is never on a command line), creates `prod-<time>.7z`, then tests the archive with the passphrase. A `.sha256` file is written next to the archive.
8. **Deletes nothing.** Copy the `.7z` and `.sha256` off this computer and check the copy's hash. Only then, and only after the retention decision, delete the unencrypted folder by hand.

Exit code 0 means a verified *partial* backup. Exit code 1 means stopped or incomplete; read the message and `BACKUP-STATUS.txt`.

**Never run `supabase db dump --dry-run` while the real password is set.** The dry run prints the script, including `PGPASSWORD`.

Structural checks prove the files are complete and in the expected format. **They do not prove the backup restores.** Only a restore test does (§5).

## 4. Restoring (never into production)
1. **Create a separate Supabase project** for the restore: not production, and not the DEV project unless that is agreed.
2. **Unpack the archive** on the trusted computer.
3. **Restore the database** in one transaction, using the method from the Supabase guide:
   ```bash
   psql --single-transaction --variable ON_ERROR_STOP=1 \
        --file roles.sql --file schema.sql \
        --command 'SET session_replication_role = replica' \
        --file data.sql --dbname "<target connection string>"
   ```
   The guide's known errors and their fixes: comment out `ALTER ... OWNER TO "supabase_admin"` lines in `schema.sql` and any `GRANT "postgres" TO "cli_login_postgres"` line in `roles.sql`.
4. **Re-create objects in managed schemas.** At minimum:
   `CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();`
5. **Upload the Storage files** from `storage-index.json`, using each object's original key and content type, with upsert. Set each bucket's public flag, size limit and MIME types from the index.
6. **Re-enter the separately managed items:** provider tokens (Vault), Auth settings, and environment values. Point a **local** portal build at the restored project, never the live Vercel deployment.
7. **Run §5** and record the result in §8.

## 5. Post-restore validation
Compare the restored project with the counts in `verification.json` and `storage-index.json`. Any query against production is read-only.
- [ ] **Schema:** the public tables, views and functions match `verification.json`. The migration-038 objects exist: `bill_agreement_period`, `create_agreement_from_package`, and the bucket `agreement-documents`.
- [ ] **Constraints, indexes and policies:** counts of constraints, indexes, policies and triggers in `public` match production. Every public table has RLS enabled.
- [ ] **Roles and grants:** `anon` has no access to business tables. The grants on the provider-cost and margin views match the repository.
- [ ] **Data:** row counts match `verification.json` for `profiles`, `invoices`, `invoice_line_items`, `payments`, `receipts`, `service_agreements`, `recurring_charges`, `recurring_charge_runs`, `provider_costs`, `resources` and `systems`. Invoice totals per currency match.
- [ ] **Authentication:** an existing client signs in with their old password. A new sign-up gets a `profiles` row (this proves the trigger). Client, staff, finance and admin each see only what they should.
- [ ] **Storage:** a deliverable and a signed agreement PDF download through the portal. Object counts per bucket match the index.
- [ ] **Application:** a local build against the restored project loads the dashboard, an invoice PDF and an agreement preview.
- [ ] **Record it:** date, who, which archive, the result and any issues, in §8.

## 6. Approvals and incidents
- Any production migration or restore needs the owner's written approval **[DECIDE who else]**.
- Before a production migration, take a §3 backup and confirm it is VERIFIED.
- **If production data is lost or corrupted:**
  1. Stop writes.
  2. Take a backup of the current state anyway.
  3. Restore into a separate project and validate it (§5).
  4. Decide with the owner how to switch over. A new project means new keys in Vercel.

## 7. Verification of this procedure (offline, 20 Oct 2026)
| Check | Result |
| --- | --- |
| CLI 2.121.0 source: what each dump includes and excludes | As described in §1 |
| Real 2.121.0 binary, `--dry-run` with a fake password | Password-free `--db-url` plus `PGPASSWORD` works; flags and exclusions as expected |
| CLI 2.121.0 scripts run with `pg_dump` 17.11 on a local PostgreSQL 17 copy of migrations 001–038 | Fixtures in `scripts/tests/fixtures`; the verifier finds 49/17/146 objects; auth and storage rows present; Vault excluded; the auth trigger absent |
| Offline restore drill of those fixtures with the §4 command | Restored without errors. Sign-ups created no profile until the trigger was re-created. |
| 45 offline tests (parsers, Storage edge cases, failure handling, a PowerShell 7 end-to-end run with stub tools) | All pass. No credentials used; no network beyond 127.0.0.1. |
| **Credential handling, real CLI 2.121.0 with real Docker and the Supabase Postgres image, against a local password-protected PostgreSQL 17 (20 Oct, evening)** | Password-free URL + `PGPASSWORD` authenticates, including a password with `"`, `$`, a backtick and spaces. A wrong `PGPASSWORD` gives *password authentication failed*. No password, `--password` alone, `SUPABASE_DB_PASSWORD` alone, or an empty URL password all give *no password supplied*. A `[YOUR-PASSWORD]` placeholder left in the URL is sent literally and gives *password authentication failed*. |
| 63 tests after the credential fix (adds the preflight, environment isolation, input checks and the real-CLI checks above) | All pass |
| **Not yet verified** | A run against production; Windows PowerShell 5.1; real 7-Zip and Docker on your PC; restoring into a real Supabase project; logins after a restore |

## 8. Log
| Date | Action | By | Source / file | Result |
| --- | --- | --- | --- | --- |
| 2026-10-02 | Logical dump found in `Backups\production-backup` | unknown | pg_dump 17.11, server 17.6; schema at migrations 001–010 | Not usable as a current backup. Source unverified. Contains auth hashes and tokens, unencrypted. |
| 2026-10-20 | Read-only dashboard check | Claude (owner signed in) | Supabase dashboard | Free plan; no backups; no PITR; buckets `agreement-documents`, `deliverables`, `finance-docs`; migration history ends at 025; migration-038 functions present |
| 2026-10-20 | Backup procedure reviewed and tested offline | Claude | `Backups\scripts` | §7. No production access. |
| 2026-10-20 15:46Z | First production run | Owner | `Backups\prod-20261020-1546Z` (kept, only an empty `roles.sql`) | Failed at `roles.sql`: *password authentication failed for user "postgres"*. Nothing exported. |
| 2026-10-20 | Authentication failure diagnosed; credential checks added | Claude | `Backups\scripts` | A non-empty, wrong password reached the pooler (§7). Retry procedure in the report. |
