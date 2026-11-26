# Client deliveries (photo and video folders in Cloudflare R2)

Status: built and tested locally, **not deployed**. Nothing here is live until
the founder approves the steps in "Going live".

## What it does

- Staff drag a whole folder (for example "Julie Final Edited", 821 MB) onto a
  project page. Every file goes straight from the browser to a private R2
  bucket in 16 MB chunks; a dropped connection only resends the chunk in flight.
- Closing the window pauses the upload. **Continue upload** on the delivery
  sends only what is missing (choose the same folder again).
- When the upload finishes the delivery can be published at once. Publishing
  opens a **30-day** window; staff can **Extend 30 days**. A daily job then
  removes the files from R2 and marks the delivery expired (the record stays).
- The client sees a **photo grid** (thumbnails made in the uploader's browser),
  opens any photo full size, downloads single files, or clicks **Download all**
  for one zip of everything (zips of 900 files per part for very large jobs).
- Admins can delete a delivery; its files are removed from R2 straight away.

## How it is built

| Piece | File |
| --- | --- |
| Tables, row-level security, publish/extend/delete RPCs (audited) | `supabase/migrations/042_client_deliveries.sql` (rollback in `down/`) |
| R2 client: SigV4 presigned URLs and signed requests, no SDK | `lib/delivery/r2.ts` |
| Rules: file types, limits, storage keys, names | `lib/delivery/rules.ts` |
| Server actions (staff upload, publish, extend, delete; downloads) | `lib/actions/deliveries.ts` |
| Browser upload engine (folder reading, chunking, retries, thumbnails, CRC-32) | `lib/delivery/uploader.ts`, `lib/delivery/crc32.ts` |
| Page loader (RLS read + signed thumbnail links) | `lib/delivery/load.ts` |
| UI (admin and client project pages) | `components/deliveries-section.tsx`, styles at the end of `app/ux.css` |
| Daily cleanup (Vercel Cron, 01:30 UTC) | `app/api/internal/deliveries/cleanup/route.ts`, `vercel.json` |
| "Download all" Worker (streams a zip from R2) | `../workers/delivery-zip/` |
| Tests | `tests/client-deliveries.test.mjs` |

Security, in short:

- The app server never carries file data and never trusts names from the
  browser: storage keys are built from ids only (`d/<project>/<delivery>/f/<file>`),
  and the database refuses any key that does not match.
- Authenticated users can only **read** the two new tables. All writes go
  through the server after a staff check, or through the audited RPCs.
- Clients see a delivery only when it is finished, published, unexpired and on
  their own project. Finance and archived staff see none (same as deliverables).
- Each upload is checked in R2 (exact size and type) before it counts.
  Upload links last 6 hours; download links 10 minutes; zip links 15 minutes.
- "Download all" links are signed by the portal (HMAC) only after the
  client's own session has proved access; the Worker verifies the signature
  and only reads keys inside that delivery's folder.

## Going live (needs approval at each step)

1. **R2 bucket.** Cloudflare dashboard → R2 → Create bucket
   `sch-client-deliveries` (private; no public access, no custom domain).
2. **CORS on the bucket** (R2 → bucket → Settings → CORS policy), replacing
   the origin with the portal's address:
   ```json
   [
     {
       "AllowedOrigins": ["https://YOUR-PORTAL-ADDRESS"],
       "AllowedMethods": ["PUT", "GET", "HEAD"],
       "AllowedHeaders": ["content-type"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
3. **API token.** R2 → Manage R2 API tokens → Create: *Object Read & Write*,
   **only** this bucket. Keep the Access Key ID and Secret.
4. **Database.** Run `supabase/migrations/042_client_deliveries.sql` in the
   Supabase SQL editor.
5. **Portal settings (Vercel → Environment Variables):**
   ```
   R2_ACCOUNT_ID=<Cloudflare account id>
   R2_ACCESS_KEY_ID=<from step 3>
   R2_SECRET_ACCESS_KEY=<from step 3>
   R2_BUCKET=sch-client-deliveries
   DELIVERY_ZIP_URL=https://sch-delivery-zip.<your-subdomain>.workers.dev
   DELIVERY_ZIP_SECRET=<a random value of 32+ characters, also given to the Worker>
   CRON_SECRET=<already set for the monitoring job; reused here>
   ```
6. **Worker.** In `workers/delivery-zip`: `npm install`, `npx wrangler login`,
   `npx wrangler secret put DELIVERY_ZIP_SECRET`, `npx wrangler deploy`.
   Needs the **Workers Paid** plan: a free Worker may read only 50 files per
   request, which is too few for a wedding.
7. **Deploy the portal**, then test with a small folder on a test project
   before using it for a client.

## Limits

Up to 3,000 files and 200 GB per delivery, 20 GB per file. Supported: JPEG,
PNG, WebP, GIF, HEIC, TIFF, DNG, MP4, MOV, M4V, MXF, WebM, MP3, WAV, M4A, PDF,
TXT, ZIP. Thumbnails are made for JPEG, PNG, WebP and GIF.

Deliveries that finish uploading but are never published keep their files
until they are published (then the 30 days start) or deleted. Uploads left
unfinished for 7 days are cleaned up automatically.
