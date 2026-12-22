// Google Sheet-driven menu.
//
// When GOOGLE_SHEET_ID is set, the menu is read server-side from the
// sheet's published CSV export:
//   https://docs.google.com/spreadsheets/d/<id>/export?format=csv&gid=<gid>
// (sheet must be shared "Anyone with the link can view").
// Edits in the sheet show up within ~60s (cache TTL). If the sheet is
// unset, unreachable, or unparseable, the built-in sample menu is used
// instead — ordering never breaks because of the sheet.
//
// Expected columns (header names are matched flexibly, case-insensitive):
//   id, name, price, category, description, photo_url, available [, veg]
import { MENU } from "./menu.mjs";

const CACHE_TTL_MS = 60 * 1000;
let cache = null; // { key, at, items }

export function __resetSheetCache() {
  cache = null;
}

// --- CSV parsing (quoted fields, embedded commas/newlines, "" escapes) ---
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const s = String(text ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => String(v).trim() !== ""));
}

const HEADER_ALIASES = {
  id: ["id", "item_id", "item id", "sku", "code"],
  name: ["name", "item", "item_name", "item name", "dish", "dish_name", "dish name", "product"],
  price: ["price", "rate", "mrp", "amount", "cost"],
  category: ["category", "section", "group", "menu_category"],
  description: ["description", "desc", "details", "about"],
  photo_url: ["photo_url", "photo url", "photo", "image_url", "image url", "image", "picture", "img"],
  available: ["available", "availability", "in_stock", "in stock", "stock", "status", "active"],
  veg: ["veg", "is_veg", "veg_non_veg", "veg/non-veg", "diet"],
};

function headerIndex(headerRow) {
  const norm = headerRow.map((h) => String(h).trim().toLowerCase());
  const idx = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const i = norm.findIndex((h) => aliases.includes(h));
    if (i >= 0) idx[field] = i;
  }
  return idx;
}

export function parsePrice(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw) : NaN;
  const cleaned = String(raw ?? "").replace(/[₹,\s]/g, "").replace(/^(rs\.?|inr)/i, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

const FALSEY = new Set(["no", "false", "0", "sold out", "soldout", "out of stock", "unavailable", "inactive", "nahi", "x", "-"]);
export function parseAvailable(raw) {
  if (raw === undefined || raw === null) return true;
  const v = String(raw).trim().toLowerCase();
  if (v === "") return true;
  return !FALSEY.has(v);
}

function parseVeg(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
  const v = String(raw).trim().toLowerCase();
  if (["veg", "yes", "true", "1", "vegetarian"].includes(v)) return true;
  if (["non-veg", "non veg", "nonveg", "no", "false", "0"].includes(v)) return false;
  return undefined;
}

function slugify(name) {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "item";
}

export function parseSheetMenu(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) return [];
  const idx = headerIndex(rows[0]);
  if (idx.name === undefined || idx.price === undefined) return [];
  const get = (row, field) => (idx[field] === undefined ? "" : String(row[idx[field]] ?? "").trim());
  const seen = new Set();
  const items = [];
  for (const row of rows.slice(1)) {
    const name = get(row, "name").slice(0, 80);
    const price = parsePrice(get(row, "price"));
    if (!name || !Number.isFinite(price) || price < 1 || price > 100000) continue;
    let id = slugify(get(row, "id") || name);
    if (seen.has(id)) { let n = 2; while (seen.has(`${id}-${n}`)) n++; id = `${id}-${n}`; }
    seen.add(id);
    const photo = get(row, "photo_url");
    const desc = get(row, "description").slice(0, 200);
    items.push({
      id,
      name,
      price,
      category: get(row, "category").slice(0, 40) || "Menu",
      desc,
      description: desc,
      photo_url: (() => { const m = photo.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]+)/); if (m) return `https://drive.google.com/thumbnail?id=${m[1]}&sz=w800`; return /^https:\/\//i.test(photo) ? photo : ""; })(),
      veg: parseVeg(idx.veg === undefined ? undefined : row[idx.veg]),
      available: parseAvailable(idx.available === undefined ? undefined : row[idx.available]),
    });
  }
  return items;
}

function builtinMenu() {
  return MENU.map((m) => ({ ...m, description: m.desc, photo_url: m.photo_url || "", available: true }));
}

// Returns { items, source: "sheet" | "builtin" }. Never throws.
export async function getMenu({ fetchImpl = globalThis.fetch, env = process.env, now = Date.now() } = {}) {
  const sheetId = String(env.GOOGLE_SHEET_ID || "").trim();
  if (!sheetId) return { items: builtinMenu(), source: "builtin" };
  const gid = String(env.GOOGLE_SHEET_GID || "0").trim() || "0";
  const key = `${sheetId}:${gid}`;
  if (cache && cache.key === key && now - cache.at < CACHE_TTL_MS) {
    return { items: cache.items, source: "sheet" };
  }
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(gid)}`;
  try {
    const res = await fetchImpl(url, { redirect: "follow" });
    if (!res || !res.ok) throw new Error(`sheet fetch status ${res?.status}`);
    const items = parseSheetMenu(await res.text());
    if (!items.length) throw new Error("sheet had no usable menu rows");
    cache = { key, at: now, items };
    return { items, source: "sheet" };
  } catch (err) {
    console.warn(`[menu] Google Sheet unavailable, using ${cache?.key === key ? "stale sheet cache" : "built-in menu"}:`, err.message);
    if (cache && cache.key === key) return { items: cache.items, source: "sheet" };
    return { items: builtinMenu(), source: "builtin" };
  }
}
