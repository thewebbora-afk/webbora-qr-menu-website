# The Urban Fork — Sample QR Table Ordering Website

A sample QR-menu ordering website by **WEBBORA — Websites That Work.**
Static frontend + serverless API. Deploys on **Vercel** (primary) or Netlify.
No build step.

## How it works

- **Homepage (`/`)** — directly asks for the **admin password**. Nothing else is visible before login.
- **After login** — the default screen is **Live orders**; tap the **Table QR codes** button to open the separate `/qr-codes` page with all table QR codes, each with a **Download PNG** button.
  Each QR encodes the full table URL, e.g. `https://your-site.vercel.app/table/5`,
  so scanning it opens that table's menu directly. Tabs also show **Live orders** and **Table bills**.
- **Table page (`/table/N`)** — open to customers via QR, no password.
  Menu → cart → place order. The customer sees only their own confirmation;
  there are no admin links and no way to jump to another table.
- **Takeaway QR (`/takeaway`)** — the first card on the `/qr-codes` page (Download PNG included).
  Keep it at the counter, or share it so customers can order from home. Same menu, no password,
  no call-waiter and **no order-more**. Takeaway checkout requires a **valid Indian mobile
  number** (10 digits starting 6–9, `+91`/`0` prefix accepted, stored as `+91XXXXXXXXXX`) —
  it is shown in admin **Live orders** and on the takeaway bill as a tap-to-call link so staff
  can **call to confirm** the order (stops fake orders from home), and it is kept in the daily
  report (admin view + DOCX/CSV download) until that report auto-deletes. Table orders don't
  need a number. After placing the order the customer directly sees their
  **order number + GST bill** (items, subtotal, GST, total). The order appears in admin
  **Live orders** labelled **🥡 TAKEAWAY** with its order number; each takeaway order is its own
  bill (already generated), which staff mark paid at the counter. When the food is done, staff tap
  **Prepared ✓** on the order — the customer's takeaway page (which polls their own order every
  2 seconds, and resumes after a reload) immediately pops up **“Your order is ready!”** with the
  order number; staff then tap **Mark handed over** at pickup.
- **Orders** reach the admin with the table number (admin auto-refreshes).
- **📍 Location check (table orders only)** — stops fake orders from a photographed
  table QR used far away. In admin **Menu** tab → **Location check**: stand inside
  the cafe, tap **Use my current location**, pick **Off / Warn me / Block far
  orders** and an "at the cafe" distance (default 300 m), then Save. Table
  customers' phones may ask for location at order time; admin Live orders shows
  **📍 At the café**, **⚠️ Placed about 2.4 km away**, or **Location not shared**.
  If GPS is off/denied the order still goes through in every mode (staff confirm
  at the table) — Block refuses only a known far location. **Takeaway orders are
  never location-checked.** Only the distance is stored, never the customer's
  exact coordinates. Optional env fallback: `RESTAURANT_LAT`, `RESTAURANT_LNG`,
  `LOCATION_CHECK_MODE` (`warn`/`block`/`off`), `LOCATION_CHECK_RADIUS_METERS`.
- **Call waiter** — customers tap **🔔 Call waiter** under the search bar;
  admin sees the call prominently (table + time) with a Done button.
  One call per table per minute (rate-limited).
- **Sound alerts** — admin chimes loudly the moment a new table/takeaway
  order or waiter call arrives (different tone for waiter), repeating every
  6 seconds until staff tap anywhere to acknowledge, with a 🔊 Sound on/off
  toggle, banner and flashing tab title. Browsers block sound until the page
  gets one tap, so after opening admin tap anywhere once (or use 🔔 Test
  sound) to enable it; a banner reminds staff if sound is still locked.
- **Menu tab (admin)** — change prices, mark sold out, delete/restore dishes,
  and add new items (name, price, category, veg/non-veg, description) without
  touching the Google Sheet. The sheet stays the base menu; admin edits merge
  on top and order prices always use the merged menu. Photos via **Menu photos** tab.
- **Daily reports (Day records tab)** — **Close day** saves the day's summary
  (orders, sales, GST, per-table/takeaway totals, items sold). Each report
  **auto-deletes 7 days after it was closed** (today's report in 7 days,
  tomorrow's in 8 days, and so on); cleanup runs when admin opens/downloads
  Day records or closes a day, and expired reports are never shown. Use the
  **⬇ Download DOCX / CSV** button on a report, or **Download all reports**,
  to save a copy before it deletes.
- **One running bill per table** — every order at a table adds to the same bill
  until staff **Generate bill** (ordering then pauses for that table) and **Mark paid**.
  After payment the table starts a fresh bill.
- **No duplicate orders** — each checkout carries one random id; a double-tap
  or a retry after a lost response returns the same order instead of creating
  a second one. Order status only moves forward (placed → preparing →
  ready/served), and double-taps on Generate bill / Mark paid / Close day are
  harmless no-ops, never errors. Reloading the takeaway page shows the order
  number + bill again and keeps watching for the ready popup.

## Security

- Admin password lives only in the `ADMIN_PASSWORD` environment variable — never in code.
- Constant-time password comparison (SHA-256 digests), 5 wrong attempts → 5-minute IP lockout.
- Signed, expiring (8h) session tokens; every admin API call is re-verified server-side.
- Prices are re-calculated on the server from the menu — client-sent prices are ignored.
- Customers can only view their own order, using a private random token (stored hashed).
- Orders/bills are stored in a **private** Vercel Blob store (never a public URL),
  read with consistent (`useCache: false`) reads so new orders show immediately.
- Security headers (incl. CSP + HSTS) via `vercel.json` (and `netlify.toml`); admin pages are `noindex`.
- Rate limits: login lockout, call-waiter 1/min/table, orders capped per IP/table;
  request bodies capped at 1MB; menu input validated (price ₹1–₹1,00,000, length caps)
  and all item text HTML-escaped when rendered (XSS-safe).

## Deploy on Vercel (from GitHub)

1. Push this folder to a GitHub repository.
2. In Vercel: **Add New → Project → Import** the GitHub repo.
   Framework preset: **Other**. No build command, no output directory override —
   `public/` is served statically, `api/[...path].mjs` is the serverless API,
   and `vercel.json` rewrites `/table/:n` to the menu page.
3. **Create the storage (important):** in the Vercel dashboard open the project →
   **Storage → Create Database → Blob**, choose **Private** access, and connect it
   to this project. Vercel injects `BLOB_READ_WRITE_TOKEN` automatically.
   (A public store will not work — the code deliberately uses private access so
   customer orders are never publicly readable.)
4. In **Settings → Environment Variables**, add:
   - `ADMIN_PASSWORD` — your staff admin password (required)
   - `SESSION_SECRET` — a long random string (recommended)
   - `TABLE_COUNT` — number of tables (optional, default `8`)
   - `GOOGLE_SHEET_ID` — optional, for the Google Sheet menu (see below)
5. **Deploy** (or redeploy after adding env vars — they apply to new deployments).
6. Open the site URL → homepage asks for the password → log in → Live orders opens; tap Table QR codes and download each table PNG.

## Deploy on Netlify (alternative)

The same repo still deploys on Netlify: **Add new site → Import an existing
project → GitHub**, settings come from `netlify.toml` (publish `public`,
functions `netlify/functions`), add the same env vars (`ADMIN_PASSWORD`,
`SESSION_SECRET`, `TABLE_COUNT`), then trigger a deploy. Storage uses
Netlify Blobs automatically there.

## Run locally

```bash
npm install
npm test          # flow test: order -> bill -> generate -> pay -> fresh bill
npx vercel dev    # full local site + functions (set ADMIN_PASSWORD in .env.local)
```

Copy `.env.example` to `.env.local` for local development. Never commit a real env file.
Without blob credentials, storage falls back to in-memory (data resets on restart) —
fine for testing, not for production.

## Menu from a Google Sheet (admin-editable)

The menu — items, prices, photos, availability — can be managed from a
Google Sheet. Change a price, item or photo in the sheet and the customer
menu reflects it within about a minute. No redeploy needed.

1. Create a Google Sheet and import **`menu-sheet-template.csv`** from this
   repo (File → Import → Upload), or copy its columns into a new sheet:
   `id, name, price, category, description, photo_url, available, veg`
   - `category` — shown as a section heading on the customer menu (e.g.
     Starters, Mains, Desserts), in the sheet's order of first appearance,
     with category filter chips on top. Blank category groups under "Menu".
   - `photo_url` — direct link to the dish photo (https://…); blank shows a placeholder.
   - `available` — `yes` to show/order, `no` (or `sold out`) to mark sold out.
   - Keep the header row. Header names are matched flexibly (e.g. `Item Name`,
     `Rate`, `Photo` also work).
2. Share the sheet: **Share → General access → "Anyone with the link" → Viewer**.
   (The website only reads it; customers never see the sheet.)
3. Copy the sheet ID from its URL:
   `https://docs.google.com/spreadsheets/d/`**`<THIS_IS_THE_ID>`**`/edit`
4. In Vercel → project → **Settings → Environment Variables**, add
   `GOOGLE_SHEET_ID` = that ID (and `GOOGLE_SHEET_GID` only if the menu is
   not on the first tab; default `0`). Redeploy once so the env var applies.
5. Done — edit the sheet anytime; the menu updates within ~60 seconds
   (server cache). Orders are always priced from the current sheet prices.

If the sheet is unset or unreachable, the site automatically falls back to
the built-in sample menu (`lib/menu.mjs`) so ordering never breaks.

## Customise

- Menu and prices: Google Sheet (above), or built-in fallback in `lib/menu.mjs`.
- Restaurant name/branding: `public/index.html`, `public/table.html`, colours in `public/styles.css`.
- Table count: `TABLE_COUNT` env var.
- API logic: `lib/handler.mjs` (shared by Vercel `api/[...path].mjs` and Netlify).
- Storage: `lib/store.mjs` (private Vercel Blob / Netlify Blobs / in-memory fallback).

Sample note: state is one JSON document — fine for a demo/single restaurant;
move to a database for high volume.

## Future: bill printing / POS
Akshaj (2026-12-23): no bill-print feature now. Later, connect the website to whichever billing/POS platform the restaurant already uses for printing bills.
