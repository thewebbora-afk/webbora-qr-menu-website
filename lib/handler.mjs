// Shared API handler (Web Request -> Response), used by both the Vercel
// serverless function (api/[...path].mjs) and the Netlify Function
// (netlify/functions/api.mjs).
// Public (customer, via table QR or takeaway QR): GET /api/menu,
//   POST /api/order ({table:N,...} or {takeaway:true,...}),
//   GET /api/order/:id?token=...
// Admin (password login on homepage): POST /api/admin/login,
//   GET /api/admin/state, POST /api/admin/order-status,
//   POST /api/admin/bill-generate, POST /api/admin/bill-pay,
//   POST /api/admin/photo, POST /api/admin/photo-remove,
//   POST /api/admin/waiter-done, GET /api/admin/menu,
//   POST /api/admin/menu-item, POST /api/admin/menu-add,
//   POST /api/admin/menu-delete, POST /api/admin/menu-restore,
//   GET /api/admin/day-records, POST /api/admin/close-day,
//   GET /api/admin/day-records/download?format=docx|csv[&id=N|&all=1]
// Public photo bytes: GET /api/photo/:itemId (admin-uploaded override)
import { getMenu } from "./sheet-menu.mjs";
import { loadState, saveState, savePhoto, loadPhoto, deletePhoto, StateConflictError } from "./store.mjs";
import {
  adminConfigured,
  checkPassword,
  hashToken,
  issueSession,
  newCustomerToken,
  tokenMatches,
  verifySession,
} from "./auth.mjs";

const TABLE_COUNT = Math.max(1, Math.min(100, Number(process.env.TABLE_COUNT || 8) || 8));
const MAX_FAILS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const CALL_WAITER_COOLDOWN_MS = 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024; // photo upload is the biggest legit body
const ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

function slugify(name) {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
}
function cleanText(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function validPrice(v) {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : null;
}
// Takeaway authentication: a real Indian mobile number is required so
// staff can call the customer to confirm the order (stops fake orders
// placed from home). Accepts 98765 43210, 09876543210, +91 9876543210;
// stores one canonical form: +91XXXXXXXXXX (10 digits, starting 6-9).
// ---- Table-order location check (takeaway is NEVER checked) ----
// Stops fake table orders from a photographed QR used far away.
// Admin sets the cafe location once ("Use my current location" while
// standing in the cafe) + mode: off | warn (order comes, admin sees
// "placed about X km away") | block (far orders refused). If the
// customer's GPS is off/denied the order STILL goes through in every
// mode — a real customer at the table is never missed; admin just
// sees "location not shared". Only the distance is stored, never the
// customer's exact coordinates.
const LOCATION_MODES = ["off", "warn", "block"];
function validCoords(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}
function locationConfig(state) {
  const saved = state.settings?.locationCheck;
  const envLat = Number(process.env.RESTAURANT_LAT), envLng = Number(process.env.RESTAURANT_LNG);
  const cfg = saved && typeof saved === "object" ? saved : {
    mode: process.env.LOCATION_CHECK_MODE || "warn",
    lat: validCoords(envLat, envLng) ? envLat : null,
    lng: validCoords(envLat, envLng) ? envLng : null,
    radiusMeters: Number(process.env.LOCATION_CHECK_RADIUS_METERS) || 300,
  };
  const mode = LOCATION_MODES.includes(cfg.mode) ? cfg.mode : "off";
  const radiusMeters = Math.max(50, Math.min(5000, Math.round(Number(cfg.radiusMeters) || 300)));
  const lat = Number(cfg.lat), lng = Number(cfg.lng);
  const hasLocation = validCoords(lat, lng);
  return { mode, radiusMeters, lat: hasLocation ? lat : null, lng: hasLocation ? lng : null,
           hasLocation, enabled: mode !== "off" && hasLocation };
}
function distanceMeters(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function formatDistance(m) {
  if (!Number.isFinite(m)) return "";
  return m < 950 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
}
// Verdict for one table order. cfg from locationConfig(state).
function checkTableLocation(cfg, raw) {
  if (cfg.mode === "off") return { status: "off", mode: cfg.mode, radiusMeters: cfg.radiusMeters, distanceMeters: null };
  if (!cfg.hasLocation) return { status: "not-setup", mode: cfg.mode, radiusMeters: cfg.radiusMeters, distanceMeters: null };
  const lat = Number(raw?.lat), lng = Number(raw?.lng);
  if (!validCoords(lat, lng)) {
    return { status: "not-shared", mode: cfg.mode, radiusMeters: cfg.radiusMeters, distanceMeters: null };
  }
  const dist = distanceMeters(cfg.lat, cfg.lng, lat, lng);
  // Indoor GPS is fuzzy: forgive the reported accuracy (capped) so a
  // customer inside a big cafe/mall is never flagged by GPS drift.
  const accuracy = Math.min(200, Math.max(0, Number(raw?.accuracy) || 0));
  const effective = Math.max(0, dist - accuracy);
  return {
    status: effective <= cfg.radiusMeters ? "at-cafe" : "far",
    mode: cfg.mode, radiusMeters: cfg.radiusMeters,
    distanceMeters: Math.round(dist),
  };
}
function normalizeIndianMobile(v) {
  if (typeof v !== "string" && typeof v !== "number") return null;
  let digits = String(v).replace(/[\s\-()]/g, "");
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (/^91\d{10}$/.test(digits)) digits = digits.slice(2);
  else if (/^0\d{10}$/.test(digits)) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}
// Sheet menu is the base; admin overrides/additions/hidden merge on top.
// Used for customer menu AND order re-pricing, so prices always match.
function mergeMenu(items, state, { includeHidden = false } = {}) {
  const overrides = state.menuOverrides || {};
  const hidden = new Set(state.menuHidden || []);
  const photos = state.photos || {};
  const merged = [];
  for (const item of [...items, ...(state.menuAdded || [])]) {
    const o = overrides[item.id] || {};
    const isHidden = hidden.has(item.id);
    if (isHidden && !includeHidden) continue;
    merged.push({
      ...item,
      price: o.price ?? item.price,
      available: o.available ?? item.available,
      hidden: isHidden,
      addedByAdmin: Boolean(item.addedByAdmin),
      photo_url: photos[item.id] ? `/api/photo/${item.id}?v=${photos[item.id].updatedAt}` : item.photo_url || "",
      photoUploaded: Boolean(photos[item.id]),
    });
  }
  return merged;
}
// Fixed-window rate limit stored in state. Returns true if allowed.
function rateAllow(state, key, limit, windowMs) {
  const now = Date.now();
  state.rateGuard = state.rateGuard || {};
  // Prune stale windows so state cannot grow without bound.
  for (const [k, v] of Object.entries(state.rateGuard)) {
    if (now - v.windowStart > windowMs) delete state.rateGuard[k];
  }
  const entry = state.rateGuard[key] || { count: 0, windowStart: now };
  if (entry.count >= limit) { state.rateGuard[key] = entry; return false; }
  entry.count += 1;
  state.rateGuard[key] = entry;
  return true;
}


// ---- Daily reports: kept 7 days, then auto-deleted ----
// A report closed today is deleted 7 days later; tomorrow's report
// 8 days from today, and so on. Admin can download DOCX (primary)
// or CSV any time before deletion. Cleanup runs whenever admin
// opens/downloads day records or closes a day (serverless has no always-on cron), and
// expired reports are never returned even before the cleanup save.
const REPORT_RETENTION_DAYS = 7;
const REPORT_RETENTION_MS = REPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
function reportExpiresAt(record) {
  const stamped = Date.parse(record?.expiresAt || "");
  if (Number.isFinite(stamped)) return stamped;
  const closed = Date.parse(record?.closedAt || "");
  if (Number.isFinite(closed)) return closed + REPORT_RETENTION_MS;
  const dayEnd = Date.parse(`${record?.date || ""}T23:59:59+05:30`);
  return Number.isFinite(dayEnd) ? dayEnd + REPORT_RETENTION_MS : 0;
}
function pruneDayRecords(state, now = Date.now()) {
  const before = state.dayRecords || [];
  const kept = [];
  let changed = false;
  for (const record of before) {
    const expiresAt = reportExpiresAt(record);
    if (expiresAt <= now) { changed = true; continue; } // auto-delete
    const stamped = new Date(expiresAt).toISOString();
    if (record.expiresAt !== stamped) { record.expiresAt = stamped; changed = true; }
    kept.push(record);
  }
  state.dayRecords = kept;
  return changed;
}
function csvCell(v) {
  const text = String(v ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
function csvRows(rows) {
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
function reportCsv(record) {
  const rows = [
    ["Daily report", record.date],
    ["Closed at", record.closedAt],
    ["Auto-deletes after", record.expiresAt],
    ["Total orders", record.totalOrders],
    ["Total sales (INR)", record.totalSales],
    ["GST collected (INR)", record.gstCollected || 0],
    [],
    ["Table", "Amount (INR)"],
    ...Object.entries(record.perTable || {}).map(([t, amt]) => [t === "TAKEAWAY" ? "TAKEAWAY" : `Table ${t}`, amt]),
    [],
    ["Item", "Qty", "Amount (INR)"],
    ...(record.itemsSold || []).map((i) => [i.name, i.qty, i.amount]),
    [],
    ["Takeaway order", "Contact number", "Amount (INR)"],
    ...(record.takeawayContacts || []).map((c) => [`Order #${c.orderId}`, c.contactNumber, c.total]),
  ];
  return csvRows(rows);
}
function allReportsCsv(records) {
  const rows = [
    ["Date", "Closed at", "Auto-deletes after", "Total orders", "Total sales (INR)", "GST collected (INR)"],
    ...records.map((r) => [r.date, r.closedAt, r.expiresAt, r.totalOrders, r.totalSales, r.gstCollected || 0]),
    [],
    ["Date", "Table", "Amount (INR)"],
    ...records.flatMap((r) => Object.entries(r.perTable || {}).map(([t, amt]) =>
      [r.date, t === "TAKEAWAY" ? "TAKEAWAY" : `Table ${t}`, amt])),
    [],
    ["Date", "Item", "Qty", "Amount (INR)"],
    ...records.flatMap((r) => (r.itemsSold || []).map((i) => [r.date, i.name, i.qty, i.amount])),
    [],
    ["Date", "Takeaway order", "Contact number", "Amount (INR)"],
    ...records.flatMap((r) => (r.takeawayContacts || []).map((c) =>
      [r.date, `Order #${c.orderId}`, c.contactNumber, c.total])),
  ];
  return csvRows(rows);
}

// ---- Minimal DOCX generation (no dependency) ----
// A .docx is a ZIP of XML parts. We write stored (uncompressed)
// entries with CRC32 — small reports, opens in Word/Google Docs.
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipStore(entries) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, text } of entries) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 filenames
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const c of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
function xmlEsc(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function docxPara(text, { bold = false, size = 22, color = "", spaceAfter = 80 } = {}) {
  const rPr = `${bold ? "<w:b/>" : ""}<w:sz w:val="${size}"/>${color ? `<w:color w:val="${color}"/>` : ""}`;
  return `<w:p><w:pPr><w:spacing w:after="${spaceAfter}"/></w:pPr>` +
    `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
}
function docxTable(headers, rows) {
  const cell = (text, bold) =>
    `<w:tc><w:tcPr><w:tcBorders>` +
    ["top", "left", "bottom", "right"].map((e) => `<w:${e} w:val="single" w:sz="4" w:color="B9C4B4"/>`).join("") +
    `</w:tcBorders></w:tcPr>${docxPara(text, { bold, size: 20, spaceAfter: 0 })}</w:tc>`;
  const tr = (cells, bold) => `<w:tr>${cells.map((c) => cell(c, bold)).join("")}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
    tr(headers, true) + rows.map((r) => tr(r, false)).join("") + `</w:tbl>` +
    docxPara("", { spaceAfter: 120 });
}
function inrText(n) { return `₹${Number(n || 0).toLocaleString("en-IN")}`; }
function reportDocx(records, title) {
  const body = [docxPara(title, { bold: true, size: 36, color: "1E4634", spaceAfter: 160 })];
  if (!records.length) body.push(docxPara("No daily reports saved yet."));
  for (const r of records) {
    body.push(docxPara(`Daily report — ${r.date}`, { bold: true, size: 28, color: "1E4634", spaceAfter: 100 }));
    body.push(docxPara(`Closed at: ${r.closedAt || ""}`));
    body.push(docxPara(`Auto-deletes after: ${r.expiresAt || ""} (reports are kept ${REPORT_RETENTION_DAYS} days)`));
    body.push(docxPara(`Total orders: ${r.totalOrders ?? 0}`));
    body.push(docxPara(`Total sales: ${inrText(r.totalSales)}`));
    body.push(docxPara(`GST collected: ${inrText(r.gstCollected)}`, { spaceAfter: 160 }));
    body.push(docxPara("Per-table totals", { bold: true, size: 24 }));
    body.push(docxTable(["Table", "Amount"],
      Object.entries(r.perTable || {}).map(([t, amt]) =>
        [t === "TAKEAWAY" ? "TAKEAWAY" : `Table ${t}`, inrText(amt)])));
    body.push(docxPara("Items sold", { bold: true, size: 24 }));
    body.push(docxTable(["Item", "Qty", "Amount"],
      (r.itemsSold || []).map((i) => [i.name, i.qty, inrText(i.amount)])));
    if ((r.takeawayContacts || []).length) {
      body.push(docxPara("Takeaway contacts", { bold: true, size: 24 }));
      body.push(docxTable(["Takeaway order", "Contact number", "Amount"],
        r.takeawayContacts.map((c) => [`Order #${c.orderId}`, c.contactNumber, inrText(c.total)])));
    }
  }
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    body.join("") +
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
    `<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>` +
    `</w:body></w:document>`;
  return zipStore([
    { name: "[Content_Types].xml", text:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>` },
    { name: "_rels/.rels", text:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>` },
    { name: "word/document.xml", text: documentXml },
  ]);
}
const DOCX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function downloadResponse(body, contentType, filename) {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function clientIp(req, context) {
  return (
    context?.ip ||
    req.headers.get("x-real-ip") ||
    req.headers.get("x-nf-client-connection-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",").map((v) => v.trim()).filter(Boolean).pop() ||
    "unknown"
  );
}

function isAdmin(req) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return verifySession(token);
}

async function readJson(req) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BODY_BYTES) return null;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function publicOrder(order) {
  const { tokenHash, idemHash, ...rest } = order;
  return rest;
}

async function handleOnce(req, context) {
  const url = new URL(req.url);
  // Works via /api/* (Vercel catch-all / Netlify redirect) and direct
  // /.netlify/functions/api/*
  const path = url.pathname
    .replace(/^\/\.netlify\/functions\/api/, "")
    .replace(/^\/api/, "") || "/";
  const method = req.method.toUpperCase();

  try {
    // ---------- Public: menu ----------
    if (method === "GET" && path === "/menu") {
      const { items, source } = await getMenu();
      const state = await loadState();
      const menu = mergeMenu(items, state).map(({ hidden, ...item }) => item);
      const loc = locationConfig(state);
      return json(200, { restaurant: "The Urban Fork", sample: source !== "sheet", menuSource: source, tableCount: TABLE_COUNT, gstPercent: state.settings?.gstPercent || 0, locationCheck: { enabled: loc.enabled, mode: loc.mode, radiusMeters: loc.radiusMeters }, menu });
    }

    // ---------- Public: admin-uploaded dish photo ----------
    const photoMatch = path.match(/^\/photo\/([a-z0-9][a-z0-9-]*)$/i);
    if (method === "GET" && photoMatch) {
      const bytes = await loadPhoto(photoMatch[1]);
      if (!bytes) return json(404, { error: "Photo not found." });
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          // URL carries ?v=<updatedAt>, so a changed photo gets a new URL.
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }

    // ---------- Public: place order ----------
    if (method === "POST" && path === "/order") {
      const body = await readJson(req);
      if (!body) return json(400, { error: "Invalid request." });

      // Takeaway QR (counter / from home): no table. Table QR: table N.
      const takeaway = body.takeaway === true || body.type === "takeaway";
      const table = takeaway ? null : Number(body.table);
      if (!takeaway && (!Number.isInteger(table) || table < 1 || table > TABLE_COUNT)) {
        return json(400, { error: "Invalid table number." });
      }
      if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 50) {
        return json(400, { error: "Your cart is empty." });
      }
      // Takeaway orders must carry a valid contact number — staff call
      // it to confirm before preparing. Table orders don't need one.
      const contactNumber = takeaway
        ? normalizeIndianMobile(body.contactNumber ?? body.phone ?? body.contact)
        : null;
      if (takeaway && !contactNumber) {
        return json(400, { error: "Please enter a valid 10-digit mobile number — we will call it to confirm your takeaway order." });
      }

      // Duplicate prevention: the customer page sends one random
      // clientOrderId per checkout. A double-tap, a network retry, or
      // "response lost, tap again" replays the SAME id and must return
      // the SAME order — never a second order / double bill.
      const clientOrderId = typeof body.clientOrderId === "string" &&
        /^[A-Za-z0-9-]{8,64}$/.test(body.clientOrderId) ? body.clientOrderId : null;
      const idemHash = clientOrderId ? hashToken(`order:${clientOrderId}`) : null;

      // Fetch menu BEFORE loading state so the read->write window (and
      // conflict retries) stays as small as possible.
      const { items: baseItems } = await getMenu();
      const state = await loadState();
      if (idemHash) {
        const existing = state.orders.find((o) => o.idemHash === idemHash);
        if (existing) {
          if (existing.type !== (takeaway ? "takeaway" : "table") ||
              (!takeaway && existing.table !== table)) {
            return json(409, { error: "This order was already placed. Please check with the counter." });
          }
          // Same customer retrying: hand back the same order with a
          // fresh viewing token (the old response may never have arrived).
          const token = newCustomerToken();
          existing.tokenHash = hashToken(token);
          await saveState(state);
          const bill = state.bills.find((b) => b.id === existing.billId);
          return json(200, { order: publicOrder(existing), token, billTotal: bill?.total ?? existing.total, duplicate: true });
        }
      }
      // Location check: TABLE orders only. Takeaway orders (counter /
      // from home) are never location-checked. Block mode refuses
      // only a KNOWN far location; GPS off/denied still orders.
      const locCfg = locationConfig(state);
      const locationCheck = takeaway ? null : checkTableLocation(locCfg, body.location);
      if (!takeaway && locCfg.mode === "block" && locationCheck.status === "far") {
        return json(403, {
          error: `This table QR works inside the cafe — your phone looks about ${formatDistance(locationCheck.distanceMeters)} away, so the table order was not placed. If you are at the table, please ask our staff; ordering from home? Please use the takeaway QR.`,
          locationCheck,
        });
      }
      const ip = clientIp(req, context);
      // IP limit is generous: every customer on the restaurant Wi-Fi
      // shares one public IP, so a tight per-IP cap would block real
      // orders at a busy hour. Per-table / takeaway caps still apply.
      if (!rateAllow(state, `order-ip:${ip}`, 300, 10 * 60 * 1000) ||
          (takeaway
            ? !rateAllow(state, "order-takeaway", 300, 10 * 60 * 1000)
            : !rateAllow(state, `order-table:${table}`, 60, 10 * 60 * 1000))) {
        await saveState(state);
        return json(429, { error: "Too many orders in a short time. Please wait a little and try again." });
      }

      // Re-price everything server-side from the current merged menu
      // (sheet base + admin overrides); ignore client prices.
      const menuItems = mergeMenu(baseItems, state);
      const menuById = Object.fromEntries(menuItems.map((m) => [m.id, m]));
      const items = [];
      let total = 0;
      for (const raw of body.items) {
        const dish = menuById[raw?.id];
        const qty = Number(raw?.qty);
        if (!dish) {
          return json(400, { error: "One item in your cart is no longer on the menu. Please refresh the menu and try again." });
        }
        if (dish.available === false) {
          return json(400, { error: `Sorry, ${dish.name} just sold out. Please remove it from your cart and try again.` });
        }
        if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
          return json(400, { error: `Please check the quantity for ${dish.name} (1–20).` });
        }
        // Same dish twice in one payload = one line with combined qty.
        const line = items.find((i) => i.id === dish.id);
        if (line) {
          if (line.qty + qty > 20) return json(400, { error: `Please check the quantity for ${dish.name} (1–20).` });
          line.qty += qty;
        } else {
          items.push({ id: dish.id, name: dish.name, price: dish.price, qty });
        }
        total += dish.price * qty;
      }
      const note = typeof body.note === "string" ? body.note.slice(0, 200).trim() : "";

      // One running bill per table until it is generated and paid.
      // Takeaway is different: every order is its own bill, generated
      // immediately (the customer is shown the GST bill straight away)
      // and marked paid at the counter. No order-more / running bill.
      let bill;
      if (takeaway) {
        bill = {
          id: ++state.seq.bill,
          table: null,
          type: "takeaway",
          contactNumber,
          orderIds: [],
          total: 0,
          status: "billed",
          createdAt: new Date().toISOString(),
          billedAt: new Date().toISOString(),
          paidAt: null,
        };
        state.bills.push(bill);
      } else {
        bill = state.bills.find((b) => b.table === table && b.type !== "takeaway" && b.status !== "paid");
        if (bill && bill.status === "billed") {
          return json(409, {
            error: "The bill for this table has already been generated. Please pay at the counter — new orders start after payment.",
          });
        }
        if (!bill) {
          bill = {
            id: ++state.seq.bill,
            table,
            type: "table",
            orderIds: [],
            total: 0,
            status: "open",
            createdAt: new Date().toISOString(),
            billedAt: null,
            paidAt: null,
          };
          state.bills.push(bill);
        }
      }

      const gstPercent = Number(state.settings?.gstPercent) || 0;
      const subtotal = total;
      const gstAmount = Math.round((subtotal * gstPercent) / 100);
      total = subtotal + gstAmount;
      const token = newCustomerToken();
      const order = {
        id: ++state.seq.order,
        type: takeaway ? "takeaway" : "table",
        table,
        billId: bill.id,
        items,
        subtotal,
        gstPercent,
        gstAmount,
        total,
        contactNumber,
        locationCheck,
        note,
        // Table: placed -> preparing -> served.
        // Takeaway: placed -> preparing -> ready (Prepared) -> served (handed over).
        status: "placed",
        readyAt: null,
        idemHash,
        tokenHash: hashToken(token),
        createdAt: new Date().toISOString(),
      };
      state.orders.push(order);
      bill.orderIds.push(order.id);
      bill.total += total;
      await saveState(state);

      // Customer gets only their own order + a private token to view it.
      return json(201, { order: publicOrder(order), token, billTotal: bill.total });
    }

    // ---------- Public: customer views ONLY their own order ----------
    const orderMatch = path.match(/^\/order\/(\d+)$/);
    if (method === "GET" && orderMatch) {
      const state = await loadState();
      const order = state.orders.find((o) => o.id === Number(orderMatch[1]));
      if (!order || !tokenMatches(url.searchParams.get("token") || "", order.tokenHash)) {
        return json(404, { error: "Order not found." });
      }
      return json(200, { order: publicOrder(order) });
    }

    // ---------- Public: call waiter ----------
    const callMatch = path.match(/^\/table\/(\d+)\/call-waiter$/) || (url.searchParams.get("call-waiter") ? path.match(/^\/table\/(\d+)$/) : null);
    if (method === "POST" && (callMatch || path === "/call-waiter")) {
      const body = callMatch ? null : await readJson(req);
      const table = Number(callMatch ? callMatch[1] : body?.table);
      if (!Number.isInteger(table) || table < 1 || table > TABLE_COUNT) {
        return json(400, { error: "Invalid table number." });
      }
      const state = await loadState();
      state.waiterCalls = state.waiterCalls || [];
      state.callGuard = state.callGuard || {};
      const last = state.callGuard[table] || 0;
      if (Date.now() - last < CALL_WAITER_COOLDOWN_MS) {
        return json(429, { error: "Waiter already called — please wait a minute before calling again." });
      }
      state.callGuard[table] = Date.now();
      state.seq.call = (state.seq.call || 0) + 1;
      const call = { id: state.seq.call, table, createdAt: new Date().toISOString(), status: "pending", doneAt: null };
      state.waiterCalls.push(call);
      // Keep only recent calls so state stays small.
      state.waiterCalls = state.waiterCalls.filter((c) => c.status === "pending" || Date.now() - Date.parse(c.createdAt) < 24 * 60 * 60 * 1000).slice(-100);
      await saveState(state);
      return json(201, { ok: true, call: { id: call.id, table: call.table } });
    }

    // ---------- Admin: login (homepage password gate) ----------
    if (method === "POST" && path === "/admin/login") {
      if (!adminConfigured()) {
        return json(503, { error: "Admin password is not set on the server yet (ADMIN_PASSWORD)." });
      }
      const body = await readJson(req);
      const ip = clientIp(req, context);
      const state = await loadState();
      const guard = state.loginGuard[ip] || { fails: 0, lockedUntil: 0 };

      if (guard.lockedUntil > Date.now()) {
        const mins = Math.ceil((guard.lockedUntil - Date.now()) / 60000);
        return json(429, { error: `Too many wrong attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}.` });
      }

      if (!checkPassword(body?.password)) {
        guard.fails += 1;
        if (guard.fails >= MAX_FAILS) {
          guard.lockedUntil = Date.now() + LOCKOUT_MS;
          guard.fails = 0;
        }
        state.loginGuard[ip] = guard;
        await saveState(state);
        return json(401, { error: "Wrong password." });
      }

      delete state.loginGuard[ip];
      await saveState(state);
      return json(200, { token: issueSession() });
    }

    // ---------- Admin: everything below needs a valid session ----------
    if (path.startsWith("/admin/")) {
      if (!isAdmin(req)) return json(401, { error: "Please log in again." });

      if (method === "GET" && path === "/admin/state") {
        const state = await loadState();
        return json(200, {
          tableCount: TABLE_COUNT,
          orders: state.orders.map(publicOrder),
          bills: state.bills,
          waiterCalls: (state.waiterCalls || []).filter((c) => c.status === "pending"),
          locationCheck: locationConfig(state),
        });
      }

      if (method === "POST" && path === "/admin/order-status") {
        const body = await readJson(req);
        const allowed = ["placed", "preparing", "ready", "served"];
        if (!allowed.includes(body?.status)) return json(400, { error: "Invalid status." });
        const state = await loadState();
        const order = state.orders.find((o) => o.id === Number(body.orderId));
        if (!order) return json(404, { error: "Order not found." });
        // "Prepared / Ready" is takeaway-only: it pops up on the
        // customer's takeaway page ("Your order is ready").
        if (body.status === "ready" && order.type !== "takeaway") {
          return json(400, { error: "Only takeaway orders can be marked prepared." });
        }
        // Forward-only lifecycle. A double-tap on the same button is a
        // harmless no-op; going backwards (served -> placed) is refused
        // so a stray tap can never resurrect a finished order.
        const NEXT = {
          placed: ["preparing", "ready", "served"],
          preparing: ["ready", "served"],
          ready: ["served"],
          served: [],
        };
        if (body.status !== order.status && !(NEXT[order.status] || []).includes(body.status)) {
          return json(409, { error: `Order #${order.id} is already ${order.status} — it cannot go back to ${body.status}.` });
        }
        order.status = body.status;
        if (body.status === "ready" && !order.readyAt) order.readyAt = new Date().toISOString();
        await saveState(state);
        return json(200, { order: publicOrder(order) });
      }

      if (method === "POST" && path === "/admin/bill-generate") {
        const body = await readJson(req);
        const state = await loadState();
        const bill = state.bills.find((b) => b.id === Number(body?.billId));
        if (!bill) return json(404, { error: "Bill not found." });
        if (bill.status === "paid") return json(409, { error: "This bill is already paid." });
        // Double-tap on Generate: same bill back, no error, no change.
        if (bill.status !== "billed") {
          bill.status = "billed";
          bill.billedAt = new Date().toISOString();
          await saveState(state);
        }
        return json(200, { bill });
      }

      if (method === "POST" && path === "/admin/bill-pay") {
        const body = await readJson(req);
        const state = await loadState();
        const bill = state.bills.find((b) => b.id === Number(body?.billId));
        if (!bill) return json(404, { error: "Bill not found." });
        // Double-tap on Mark paid: already paid is success, not an error.
        if (bill.status !== "paid") {
          bill.status = "paid";
          bill.paidAt = new Date().toISOString();
          await saveState(state);
        }
        // Table is now free: the next order starts a fresh bill.
        return json(200, { bill });
      }

      // Shopkeeper photo upload: phone gallery/camera -> resized JPEG
      // (base64) -> stored override that beats the sheet photo_url.
      if (method === "POST" && path === "/admin/photo") {
        const body = await readJson(req);
        const itemId = typeof body?.itemId === "string" ? body.itemId : "";
        const { items } = await getMenu();
        const menuState = await loadState();
        if (!mergeMenu(items, menuState, { includeHidden: true }).some((m) => m.id === itemId)) {
          return json(404, { error: "Menu item not found." });
        }
        const b64 = typeof body?.image === "string" ? body.image.replace(/^data:image\/jpeg;base64,/, "") : "";
        let bytes;
        try {
          bytes = Uint8Array.from(Buffer.from(b64, "base64"));
        } catch {
          return json(400, { error: "That photo could not be read. Please try another." });
        }
        // Client resizes to ~800px JPEG (~50-250KB); 600KB is a hard cap.
        if (bytes.length < 100 || bytes.length > 600 * 1024 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
          return json(400, { error: "That photo could not be used. Please pick a normal photo." });
        }
        await savePhoto(itemId, bytes);
        const state = await loadState();
        state.photos = state.photos || {};
        state.photos[itemId] = { updatedAt: Date.now() };
        await saveState(state);
        return json(200, { ok: true, photo_url: `/api/photo/${itemId}?v=${state.photos[itemId].updatedAt}` });
      }

      if (method === "POST" && path === "/admin/photo-remove") {
        const body = await readJson(req);
        const itemId = typeof body?.itemId === "string" ? body.itemId : "";
        if (!ITEM_ID_RE.test(itemId)) return json(400, { error: "Invalid item." });
        await deletePhoto(itemId);
        const state = await loadState();
        if (state.photos) delete state.photos[itemId];
        await saveState(state);
        return json(200, { ok: true });
      }

      if (method === "POST" && path === "/admin/waiter-done") {
        const body = await readJson(req);
        const state = await loadState();
        const call = (state.waiterCalls || []).find((c) => c.id === Number(body?.callId));
        if (!call) return json(404, { error: "Call not found." });
        call.status = "done";
        call.doneAt = new Date().toISOString();
        await saveState(state);
        return json(200, { ok: true });
      }

      // Admin menu editor: merged menu incl. hidden items (to restore).
      if (method === "GET" && path === "/admin/menu") {
        const { items, source } = await getMenu();
        const state = await loadState();
        return json(200, { menuSource: source, gstPercent: state.settings?.gstPercent || 0, locationCheck: locationConfig(state), menu: mergeMenu(items, state, { includeHidden: true }) });
      }

      if (method === "POST" && path === "/admin/menu-item") {
        const body = await readJson(req);
        const itemId = typeof body?.itemId === "string" ? body.itemId : "";
        if (!ITEM_ID_RE.test(itemId)) return json(400, { error: "Invalid item." });
        const hasPrice = body.price !== undefined;
        const hasAvail = body.available !== undefined;
        if (!hasPrice && !hasAvail) return json(400, { error: "Nothing to change." });
        const price = hasPrice ? validPrice(body.price) : null;
        if (hasPrice && price === null) return json(400, { error: "Price must be a whole number between ₹1 and ₹1,00,000." });
        if (hasAvail && typeof body.available !== "boolean") return json(400, { error: "Invalid availability." });
        const { items } = await getMenu();
        const state = await loadState();
        if (!mergeMenu(items, state, { includeHidden: true }).some((m) => m.id === itemId)) {
          return json(404, { error: "Menu item not found." });
        }
        state.menuOverrides = state.menuOverrides || {};
        state.menuOverrides[itemId] = {
          ...(state.menuOverrides[itemId] || {}),
          ...(hasPrice ? { price } : {}),
          ...(hasAvail ? { available: body.available } : {}),
        };
        await saveState(state);
        return json(200, { ok: true, itemId, ...state.menuOverrides[itemId] });
      }

      if (method === "POST" && path === "/admin/menu-add") {
        const body = await readJson(req);
        const name = cleanText(body?.name, 80);
        const price = validPrice(body?.price);
        const category = cleanText(body?.category, 40) || "Menu";
        const description = cleanText(body?.description, 200);
        if (name.length < 2) return json(400, { error: "Please write the dish name (at least 2 letters)." });
        if (price === null) return json(400, { error: "Price must be a whole number between ₹1 and ₹1,00,000." });
        if (body?.veg !== undefined && body.veg !== null && typeof body.veg !== "boolean") {
          return json(400, { error: "Invalid veg option." });
        }
        const { items } = await getMenu();
        const state = await loadState();
        const existing = new Set(mergeMenu(items, state, { includeHidden: true }).map((m) => m.id));
        let id = slugify(name);
        if (existing.has(id)) { let n = 2; while (existing.has(`${id}-${n}`)) n++; id = `${id}-${n}`; }
        const item = {
          id, name, price, category, desc: description, description,
          photo_url: "", veg: typeof body.veg === "boolean" ? body.veg : undefined,
          available: true, addedByAdmin: true,
        };
        state.menuAdded = state.menuAdded || [];
        if (state.menuAdded.length >= 200) return json(400, { error: "Menu is full." });
        state.menuAdded.push(item);
        await saveState(state);
        return json(201, { ok: true, item: { ...item, hidden: false, photoUploaded: false } });
      }

      if (method === "POST" && (path === "/admin/menu-delete" || path === "/admin/menu-restore")) {
        const body = await readJson(req);
        const itemId = typeof body?.itemId === "string" ? body.itemId : "";
        if (!ITEM_ID_RE.test(itemId)) return json(400, { error: "Invalid item." });
        const { items } = await getMenu();
        const state = await loadState();
        if (!mergeMenu(items, state, { includeHidden: true }).some((m) => m.id === itemId)) {
          return json(404, { error: "Menu item not found." });
        }
        state.menuHidden = state.menuHidden || [];
        if (path === "/admin/menu-delete") {
          // Admin-added items are removed for good; sheet items are hidden
          // (sheet stays untouched, item can be restored from admin).
          const addedIdx = (state.menuAdded || []).findIndex((m) => m.id === itemId);
          if (addedIdx >= 0) state.menuAdded.splice(addedIdx, 1);
          else if (!state.menuHidden.includes(itemId)) state.menuHidden.push(itemId);
        } else {
          state.menuHidden = state.menuHidden.filter((id) => id !== itemId);
        }
        await saveState(state);
        return json(200, { ok: true });
      }

      if (method === "POST" && path === "/admin/settings") {
        const body = await readJson(req);
        if (!body || (body.gstPercent === undefined && body.locationCheck === undefined)) {
          return json(400, { error: "Nothing to change." });
        }
        const state = await loadState();
        state.settings = { ...(state.settings || {}) };
        if (body.gstPercent !== undefined) {
          const gst = Number(body.gstPercent);
          if (!Number.isFinite(gst) || gst < 0 || gst > 28) {
            return json(400, { error: "GST must be a number between 0 and 28." });
          }
          state.settings.gstPercent = Math.round(gst * 100) / 100;
        }
        if (body.locationCheck !== undefined) {
          const lc = body.locationCheck || {};
          const mode = lc.mode;
          if (!LOCATION_MODES.includes(mode)) {
            return json(400, { error: "Location check mode must be off, warn or block." });
          }
          const radiusMeters = Math.round(Number(lc.radiusMeters ?? 300));
          if (!Number.isFinite(radiusMeters) || radiusMeters < 50 || radiusMeters > 5000) {
            return json(400, { error: "Location radius must be between 50 and 5000 metres." });
          }
          const prev = locationConfig(state);
          let lat = lc.lat === undefined ? prev.lat : Number(lc.lat);
          let lng = lc.lng === undefined ? prev.lng : Number(lc.lng);
          if (lc.lat === null && lc.lng === null) { lat = null; lng = null; }
          if ((lat !== null || lng !== null) && !validCoords(lat, lng)) {
            return json(400, { error: "That cafe location could not be read. Please tap \u201cUse my current location\u201d while standing in the cafe." });
          }
          if (mode !== "off" && !validCoords(lat, lng)) {
            return json(400, { error: "First tap \u201cUse my current location\u201d while standing in the cafe, then save." });
          }
          state.settings.locationCheck = { mode, radiusMeters, lat, lng };
        }
        await saveState(state);
        return json(200, { ok: true, gstPercent: state.settings.gstPercent || 0, locationCheck: locationConfig(state) });
      }

      // Full reset to clean sheet state (test cleanup): clears orders,
      // bills, calls, menu overrides/added/hidden, uploaded photos, GST.
      if (method === "POST" && path === "/admin/reset") {
        const state = await loadState();
        for (const itemId of Object.keys(state.photos || {})) await deletePhoto(itemId);
        state.orders = []; state.bills = []; state.waiterCalls = [];
        state.callGuard = {}; state.rateGuard = {};
        state.menuOverrides = {}; state.menuAdded = []; state.menuHidden = [];
        state.photos = {}; state.settings = { gstPercent: 0, locationCheck: { mode: "off", radiusMeters: 300, lat: null, lng: null } };
        state.seq = { order: 0, bill: 0, call: 0 };
        await saveState(state);
        return json(200, { ok: true });
      }

      if (method === "GET" && path === "/admin/day-records") {
        const state = await loadState();
        if (pruneDayRecords(state)) await saveState(state); // 7-day auto-delete
        return json(200, { records: [...state.dayRecords].reverse(), retentionDays: REPORT_RETENTION_DAYS });
      }

      // Download a daily report before it auto-deletes: one day
      // (?id=N) or every saved day (?all=1), as DOCX (primary) or CSV.
      if (method === "GET" && path === "/admin/day-records/download") {
        const format = (url.searchParams.get("format") || "docx").toLowerCase();
        if (format !== "docx" && format !== "csv") {
          return json(400, { error: "Format must be docx or csv." });
        }
        const state = await loadState();
        if (pruneDayRecords(state)) await saveState(state);
        const idParam = url.searchParams.get("id");
        if (idParam !== null) {
          const record = state.dayRecords.find((r) => r.id === Number(idParam));
          if (!record) return json(404, { error: "That daily report is not available (it may have auto-deleted after 7 days)." });
          const safeDate = String(record.date || record.id).replace(/[^0-9A-Za-z-]/g, "");
          return format === "docx"
            ? downloadResponse(reportDocx([record], "WEBBORA — Daily Report"), DOCX_CONTENT_TYPE, `daily-report-${safeDate}.docx`)
            : downloadResponse(reportCsv(record), "text/csv; charset=utf-8", `daily-report-${safeDate}.csv`);
        }
        const records = [...state.dayRecords];
        return format === "docx"
          ? downloadResponse(reportDocx(records, "WEBBORA — Daily Reports"), DOCX_CONTENT_TYPE, "daily-reports-all.docx")
          : downloadResponse(allReportsCsv(records), "text/csv; charset=utf-8", "daily-reports-all.csv");
      }

      // Close day / start new day: save a summary record, clear active
      // orders/bills/waiter calls. Menu, photos and day records stay.
      if (method === "POST" && path === "/admin/close-day") {
        const state = await loadState();
        // Double-tap / retry right after closing: return the report
        // just saved instead of creating an empty duplicate report.
        const last = (state.dayRecords || [])[state.dayRecords.length - 1];
        if (state.orders.length === 0 && state.bills.length === 0 && last &&
            Date.now() - Date.parse(last.closedAt || "") < 5 * 60 * 1000) {
          return json(200, { ok: true, record: last, duplicate: true });
        }
        const perTable = {};
        const itemsMap = new Map();
        let totalSales = 0;
        let gstCollected = 0;
        for (const order of state.orders) {
          totalSales += order.total;
          gstCollected += order.gstAmount || 0;
          const bucket = order.type === "takeaway" ? "TAKEAWAY" : order.table;
          perTable[bucket] = (perTable[bucket] || 0) + order.total;
          for (const item of order.items) {
            const cur = itemsMap.get(item.name) || { name: item.name, qty: 0, amount: 0 };
            cur.qty += item.qty;
            cur.amount += item.price * item.qty;
            itemsMap.set(item.name, cur);
          }
        }
        const now = new Date();
        const date = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // YYYY-MM-DD IST
        pruneDayRecords(state, now.getTime());
        const record = {
          id: Math.max(0, ...state.dayRecords.map((r) => Number(r.id) || 0)) + 1,
          date,
          closedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + REPORT_RETENTION_MS).toISOString(),
          totalOrders: state.orders.length,
          totalSales,
          gstCollected,
          perTable,
          // Takeaway contact numbers stay in the report (7-day retention)
          // so staff can call customers back about that day's orders.
          takeawayContacts: state.orders
            .filter((o) => o.type === "takeaway" && o.contactNumber)
            .map((o) => ({ orderId: o.id, contactNumber: o.contactNumber, total: o.total })),
          itemsSold: [...itemsMap.values()].sort((a, b) => b.qty - a.qty),
        };
        state.dayRecords = [...state.dayRecords, record];
        state.orders = [];
        state.bills = [];
        state.waiterCalls = [];
        state.callGuard = {};
        state.rateGuard = {};
        state.seq = { order: 0, bill: 0, call: 0 };
        await saveState(state);
        return json(200, { ok: true, record });
      }

      return json(404, { error: "Not found." });
    }

    return json(404, { error: "Not found." });
  } catch (err) {
    if (err instanceof StateConflictError) throw err; // wrapper retries
    console.error("api error", err);
    return json(500, { error: "Something went wrong. Please try again." });
  }
}

// Retry whole request on optimistic-concurrency conflict (another
// order/admin action saved first). Body is cloned per attempt.
export default async function handler(req, context) {
  let pristine = null;
  try { pristine = req.clone(); } catch { /* bodyless */ }
  for (let attempt = 0; ; attempt++) {
    try {
      return await handleOnce(attempt === 0 ? req : pristine.clone(), context);
    } catch (err) {
      if (!(err instanceof StateConflictError) || attempt >= 40) {
        if (err instanceof StateConflictError) return json(503, { error: "Very busy right now — please try again in a few seconds." });
        throw err;
      }
      await new Promise((r) => setTimeout(r, Math.min(400, 15 * attempt + Math.random() * 60)));
    }
  }
}
