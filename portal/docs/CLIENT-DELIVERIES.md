# Client deliveries (photo and video folders in Cloudflare R2)

Status: live since 26 Nov 2026 (portal.synergyconceptshub.com, Worker
`sch-delivery-zip.synergycapturefilms.workers.dev`). First test delivery passed:
upload, photo grid, single download and Download all.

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

## Galleries, albums and the payment lock (migrations 043 and 044)

- Each delivery opens as a **gallery page**: cover photo, title and event date,
  album tabs, a justified grid that keeps every photo's shape, and a
  full-screen viewer (arrows, swipe, slideshow) that always fits the whole photo.
  Clients heart photos; staff see the count and can copy the file names.
- **Albums** (044): subfolders of an uploaded folder become albums
  automatically. On the staff gallery, **Organise albums** creates, renames,
  reorders and deletes albums, and moves selected photos between them. Clients
  see each album as a tab. Deleting an album keeps its photos.
- **Downloads are locked until the project is paid.** Originals and "Download
  all" open only when the project has at least one issued invoice and every
  issued invoice on that project is paid in full. Invoices on other projects do
  not count. Staff can **Allow downloads now** for one delivery (audited).
  Before that, clients view web-size previews (2048 px); there is no watermark.
- The uploader's browser makes a 640 px thumbnail and a 2048 px preview of each
  photo, and a poster frame for each video. Videos play only once downloads
  are open. (Migration 043 also added a `preview_wm_key` column for watermarked
  previews; it is no longer used.)
- **Share links** (`/g/<token>`, signed with `DELIVERY_ZIP_SECRET`; changing
  that secret stops every existing share link): the client (or staff) creates
  a view-only link and can send it straight to WhatsApp or email. No sign-in,
  never downloadable, stops working when the delivery expires or the link is
  reset.
- Deliveries uploaded before migration 043 have no previews: they show
  thumbnails only. Upload again to get full previews.

## Photos and Films, uploading into albums, album downloads (migration 045)

- A gallery has two parts. **Photos**: albums shown as tabs. **Films**: albums
  such as Highlights, Feature film and Full video, each film with a poster,
  played in the viewer and downloadable on its own. Each album is in one part
  (chosen when it is created; **Albums → Edit** changes it).
- **Upload album by album**: on the project page choose **New gallery → Create
  an empty gallery first**, open it, choose **Albums**, create the albums, then
  use **Upload** next to each album (or "Upload to <album>" above its photos).
  Files go straight into that album and are stored under the album's name.
  **Upload** in the gallery header can also make albums from the folder names.
  Files added to a published gallery stay hidden from the client until they
  finish uploading.
- **Downloads** once the project is paid: **Download all**, **Download
  <album>** on each album, **Download** on each film, and single photos from the
  viewer (and the ↓ on each photo on a computer). The portal writes the list of
  files for each zip when the link is made (`z/all.json`, `z/a-<album>.json`),
  so zips always match the gallery. The Worker must be redeployed for album zips.
- **Invoices must be linked to the project.** If a paid invoice has no project,
  the staff gallery says so and offers **Link to this project** (finance or
  admin).

## Paying from the gallery, album selection, view counts, web-size downloads (migration 047)

- **Pay from the gallery.** A locked gallery's pay button starts the same
  Paystack payment as the invoice page, then Paystack returns the client to the
  gallery (`?paid=<invoice id>`). The page re-checks every 3 seconds (up to
  90 seconds) until the webhook has recorded the payment and downloads open.
  Paystack may only return to a gallery or page of that invoice's own project.
- **Album selection.** Staff choose **Selection**, set how many photos (for example
  60) and what for ("printed album"). The client's hearts become their choice,
  capped at that number by the database. **Send my selection** freezes it and
  emails the file names to the studio address; staff can **Let them change it**.
  Staff can **Download selection** (a zip of the chosen originals).
- **View counts.** Client visits (reloads within 10 minutes count once) and
  every share-link opening are counted per day; the staff note shows them and
  when the client first downloaded anything.
- **Web size.** In the viewer, **Web size** downloads the 2048 px copy (good for
  WhatsApp and Instagram); **Download** is always the original.
- **Studio footer** on shared galleries: "Book your event on WhatsApp" (the
  business number) and a link to the website.
- The Worker must be redeployed for selection zips (selection `sel`).

## Client messages (migration 048)

- **Gallery ready.** Publishing a gallery emails the client a link (once). The
  staff gallery shows "Client emailed <date>", with **Email again** and
  **WhatsApp message** (a ready-written message to the client's phone number on
  their profile, sent by you from your own WhatsApp).
- **Closing reminders.** The daily job emails the client 7 days and 1 day before
  a gallery closes. In the last 7 days the client also sees the closing date and
  **Ask for more time**, which emails the studio; the staff gallery then offers
  **Extend 30 days**. Extending restarts the reminders.
- **Review request.** When `GOOGLE_REVIEW_URL` is set (your Google review link,
  starting with https://), the daily job asks the client for a review 3 days
  after their first download, once per gallery. Unset: no review emails.
- All of these need email set up (`RESEND_API_KEY`); without it nothing is sent
  and the staff gallery says so.

## Photo order, hiding, deleting, album sets (migration 049)

- **Albums → Add a set of albums**: a standard set (Wedding; Introduction or
  Kukyala; Portrait session) or the same albums as a past gallery. Only albums
  that are not there yet are added. The standard sets are in
  `ALBUM_TEMPLATES` in `components/delivery-gallery.tsx`.
- **Arrange**: open an album tab, choose **Albums**, then **Arrange <album>**.
  Drag photos (or use the arrows on a phone) and **Save order**. Clients see
  that order; "All" follows the album order. Photos never arranged sort by name.
- **Hide selected / Show selected**: hidden photos stay in the gallery for staff
  (marked HIDDEN) but clients and share links never see them; the database
  enforces this.
- **Delete selected** (administrators only, audited as `delivery.files_deleted`)
  removes the photos and their files from storage for good.

## Extras: comments, guest downloads, cover layouts, protected links, home screen (migration 050)

- **Comments on photos.** In the viewer the client chooses **Comment** and writes
  a note ("brighten this one"). Staff see the count on the photo, a
  **Comments** tab, and the notes in the viewer with **Mark done**. Clients can
  remove their own note until it is marked done.
- **Guest downloads.** **Edit name and layout → Guests with the share link can
  download web-size photos**. Guests then get **Download** in the viewer (the
  2048 px copy only, never originals; hidden photos never).
- **Cover layouts** (same dialog): full-width photo, photo beside the name, or
  the name over the photo.
- **Protected share links.** In **Share**, set a password (stored as a scrypt
  hash; guests type only the password, and the browser stays unlocked for 30
  days, until the password changes) and a date the link stops working.
- **Add to home screen.** Client and guest gallery pages have their own app
  manifest (`/g/open/<project>/<delivery>/manifest.webmanifest` and
  `/g/<token>/manifest.webmanifest`), so the icon opens that gallery. A hint
  offers the install on Android and explains Share → Add to Home Screen on iPhone.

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
| Gallery page, viewer, share page | `components/delivery-gallery.tsx`, `app/{client,admin}/projects/[id]/gallery/[deliveryId]`, `app/g/[token]` |
| Tests | `tests/client-deliveries.test.mjs`, `tests/delivery-galleries.test.mjs` |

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
   `npx wrangler deploy`, then set the secret by piping it (pasting into the
   hidden prompt can drop characters on Windows):
   `$s = Read-Host "Secret"; $s | npx wrangler secret put DELIVERY_ZIP_SECRET`.
   Check `https://<worker>/health`: `secret_length` must equal the portal's
   value, and `secret_fingerprint` must equal the first 8 hex characters of
   SHA-256 of the portal's `DELIVERY_ZIP_SECRET`.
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
