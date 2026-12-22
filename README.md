# The Urban Fork — Sample QR Table Ordering Website

A sample QR-menu ordering website by **WEBBORA — Websites That Work.**
Static frontend + serverless API. Deploys on **Vercel** (primary) or Netlify.
No build step.

## How it works

- **Homepage (`/`)** — directly asks for the **admin password**. Nothing else is visible before login.
- **After login** — the first screen shows **all table QR codes** (printable sheet).
  Each QR encodes the full table URL, e.g. `https://your-site.vercel.app/table/5`,
  so scanning it opens that table's menu directly. Tabs also show **Live orders** and **Table bills**.
- **Table page (`/table/N`)** — open to customers via QR, no password.
  Menu → cart → place order. The customer sees only their own confirmation;
  there are no admin links and no way to jump to another table.
- **Orders** reach the admin with the table number (admin auto-refreshes).
- **One running bill per table** — every order at a table adds to the same bill
  until staff **Generate bill** (ordering then pauses for that table) and **Mark paid**.
  After payment the table starts a fresh bill.

## Security

- Admin password lives only in the `ADMIN_PASSWORD` environment variable — never in code.
- Constant-time password comparison (SHA-256 digests), 5 wrong attempts → 5-minute IP lockout.
- Signed, expiring (8h) session tokens; every admin API call is re-verified server-side.
- Prices are re-calculated on the server from the menu — client-sent prices are ignored.
- Customers can only view their own order, using a private random token (stored hashed).
- Orders/bills are stored in a **private** Vercel Blob store (never a public URL),
  read with consistent (`useCache: false`) reads so new orders show immediately.
- Security headers via `vercel.json` (and `netlify.toml`); admin pages are `noindex`.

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
5. **Deploy** (or redeploy after adding env vars — they apply to new deployments).
6. Open the site URL → homepage asks for the password → log in → print the table QR codes.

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

## Customise

- Menu and prices: `lib/menu.mjs` (single source of truth).
- Restaurant name/branding: `public/index.html`, `public/table.html`, colours in `public/styles.css`.
- Table count: `TABLE_COUNT` env var.
- API logic: `lib/handler.mjs` (shared by Vercel `api/[...path].mjs` and Netlify).
- Storage: `lib/store.mjs` (private Vercel Blob / Netlify Blobs / in-memory fallback).

Sample note: state is one JSON document — fine for a demo/single restaurant;
move to a database for high volume.
