# The Urban Fork — Sample QR Table Ordering Website

A sample QR-menu ordering website by **WEBBORA — Websites That Work.**
Static frontend + Netlify Functions + Netlify Blobs storage. No build step.

## How it works

- **Homepage (`/`)** — directly asks for the **admin password**. Nothing else is visible before login.
- **After login** — the first screen shows **all table QR codes** (printable sheet).
  Each QR encodes the full table URL, e.g. `https://your-site.netlify.app/table/5`,
  so scanning it opens that table's menu directly. Tabs also show **Live orders** and **Table bills**.
- **Table page (`/table/N`)** — open to customers via QR, no password.
  Menu → cart → place order. The customer sees only their own confirmation;
  there are no admin links and no way to jump to another table.
- **Orders** reach the admin instantly (auto-refresh) with the table number.
- **One running bill per table** — every order at a table adds to the same bill
  until staff **Generate bill** (ordering then pauses for that table) and **Mark paid**.
  After payment the table starts a fresh bill.

## Security

- Admin password lives only in the `ADMIN_PASSWORD` environment variable — never in code.
- Constant-time password comparison (SHA-256 digests), 5 wrong attempts → 5-minute IP lockout.
- Signed, expiring (8h) session tokens; every admin API call is re-verified server-side.
- Prices are re-calculated on the server from the menu — client-sent prices are ignored.
- Customers can only view their own order, using a private random token (stored hashed).
- Security headers via `netlify.toml`; admin pages are `noindex`.

## Deploy on Netlify (from GitHub)

1. Push this folder to a GitHub repository.
2. In Netlify: **Add new site → Import an existing project → GitHub** and pick the repo.
   Build settings are read from `netlify.toml` (publish `public`, functions `netlify/functions`) — no build command needed.
3. In Netlify: **Site configuration → Environment variables**, add:
   - `ADMIN_PASSWORD` — your staff admin password (required)
   - `SESSION_SECRET` — a long random string (recommended)
   - `TABLE_COUNT` — number of tables (optional, default `8`)
4. **Deploys → Trigger deploy** (env vars apply to new deploys).
5. Open the site URL → homepage asks for the password → log in → print the table QR codes.

Netlify Blobs storage is provisioned automatically for the site; orders and bills
persist there. (Sample note: state is one JSON document — fine for a demo/single
restaurant; move to a database for high volume.)

## Run locally

```bash
npm install
npm test          # flow test: order -> bill -> generate -> pay -> fresh bill
npx netlify dev   # full local site + functions (set ADMIN_PASSWORD in .env)
```

Copy `.env.example` to `.env` for local development. Never commit a real `.env`.

## Customise

- Menu and prices: `netlify/functions/_lib/menu.mjs` (single source of truth).
- Restaurant name/branding: `public/index.html`, `public/table.html`, colours in `public/styles.css`.
- Table count: `TABLE_COUNT` env var.
