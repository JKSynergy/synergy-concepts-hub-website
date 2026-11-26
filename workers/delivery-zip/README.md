# sch-delivery-zip

Cloudflare Worker behind the portal's **Download all** button. It streams a
stored (uncompressed) ZIP of a client delivery straight from the private R2
bucket `sch-client-deliveries`, using the delivery's `manifest.json` (written by
the portal when an upload finishes). Photos and videos are already compressed,
so nothing is recompressed and almost no CPU is used.

- `GET /zip/<token>/<part>`: `<token>` is signed by the portal (HMAC-SHA256,
  valid 15 minutes) with the shared `DELIVERY_ZIP_SECRET`; `<part>` starts at 1
  (900 files per zip).
- ZIP64 is used automatically for files or archives over 4 GB.
- File checksums (CRC-32) come from the uploader's browser, so each file is
  piped once, with an exact `Content-Length` for the client's progress bar.

## Deploy (needs approval)

```
npm install
npx wrangler login
npx wrangler secret put DELIVERY_ZIP_SECRET   # same value as the portal
npx wrangler deploy
```

Put the resulting `https://sch-delivery-zip.<subdomain>.workers.dev` address in
the portal's `DELIVERY_ZIP_URL`. Requires the Workers Paid plan (free Workers
can read only 50 objects per request).
