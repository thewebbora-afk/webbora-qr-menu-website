// Daily reports: auto-delete 7 days after close (today's in 7 days,
// tomorrow's in 8), download per day / all as DOCX (primary) or CSV.
// Run: npm test (in-memory storage)
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
process.env.TABLE_COUNT = "8";

const { default: handler } = await import("../lib/handler.mjs");
const { __resetMemory, loadState, saveState } = await import("../lib/store.mjs");
__resetMemory();

let passed = 0;
function check(name, cond) {
  if (!cond) throw new Error(`FAILED: ${name}`);
  passed++;
  console.log(`  ok - ${name}`);
}

async function call(method, path, { body, token, ip = "1.2.3.4" } = {}) {
  const req = new Request(`https://example.vercel.app${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handler(req, { ip });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let data = {};
  try { data = JSON.parse(text); } catch { /* CSV / DOCX */ }
  return { status: res.status, data, text, bytes, headers: res.headers };
}

const login = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" } });
const token = login.data.token;
check("admin login", Boolean(token));

// Seed reports: 8 days old (expired), 6 days old (kept, ~1 day left),
// and one with no expiresAt closed 10 days ago (legacy, expired).
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const seed = (id, daysAgo, extra = {}) => ({
  id,
  date: new Date(now - daysAgo * DAY).toISOString().slice(0, 10),
  closedAt: new Date(now - daysAgo * DAY).toISOString(),
  totalOrders: id,
  totalSales: id * 100,
  gstCollected: id * 5,
  perTable: { "1": id * 60, TAKEAWAY: id * 40 },
  itemsSold: [{ name: `Dish, "Special" ${id}`, qty: id, amount: id * 100 }],
  ...extra,
});
const state = await loadState();
state.dayRecords = [
  seed(1, 8, { expiresAt: new Date(now - DAY).toISOString() }),
  seed(2, 6, { expiresAt: new Date(now + DAY).toISOString() }),
  seed(3, 10), // legacy record, no expiresAt stamp
];
await saveState(state);

console.log("7-day auto-delete");
const unauth = await call("GET", "/api/admin/day-records/download?all=1&format=csv");
check("unauth download -> 401", unauth.status === 401);
const list = await call("GET", "/api/admin/day-records", { token });
check("expired reports auto-deleted, 6-day-old kept",
  list.status === 200 && list.data.records.length === 1 && list.data.records[0].id === 2);
check("retentionDays reported as 7", list.data.retentionDays === 7);
const after = await loadState();
check("cleanup persisted to storage", after.dayRecords.length === 1 && after.dayRecords[0].id === 2);

console.log("download one day");
const csv = await call("GET", "/api/admin/day-records/download?id=2&format=csv", { token });
check("CSV download headers + filename",
  csv.status === 200 && /text\/csv/.test(csv.headers.get("content-type")) &&
  /daily-report-.*\.csv/.test(csv.headers.get("content-disposition")));
check("CSV has summary, table, takeaway and items (quoted)",
  csv.text.includes("Total sales (INR),200") && csv.text.includes("Table 1,120") &&
  csv.text.includes("TAKEAWAY,80") && csv.text.includes('"Dish, ""Special"" 2",2,200'));
const docxOne = await call("GET", "/api/admin/day-records/download?id=2&format=docx", { token });
check("DOCX download headers + filename",
  docxOne.status === 200 &&
  /wordprocessingml\.document/.test(docxOne.headers.get("content-type")) &&
  /daily-report-.*\.docx/.test(docxOne.headers.get("content-disposition")));
const eocd = docxOne.bytes.slice(-22);
check("DOCX is a valid ZIP package (local + end-of-central-directory, required parts)",
  docxOne.bytes[0] === 0x50 && docxOne.bytes[1] === 0x4b &&
  docxOne.bytes[2] === 0x03 && docxOne.bytes[3] === 0x04 &&
  eocd[0] === 0x50 && eocd[1] === 0x4b && eocd[2] === 0x05 && eocd[3] === 0x06 &&
  (eocd[10] | (eocd[11] << 8)) === 3 &&
  docxOne.text.includes("[Content_Types].xml") &&
  docxOne.text.includes("_rels/.rels") &&
  docxOne.text.includes("word/document.xml"));
check("DOCX document.xml has summary, tables, items (XML-escaped)",
  docxOne.text.includes("Daily report") && docxOne.text.includes("Total sales:") &&
  docxOne.text.includes("TAKEAWAY") &&
  docxOne.text.includes("Dish, &quot;Special&quot; 2"));
const jsonGone = await call("GET", "/api/admin/day-records/download?id=2&format=json", { token });
check("JSON format removed -> 400", jsonGone.status === 400);
const gone = await call("GET", "/api/admin/day-records/download?id=1&format=csv", { token });
check("expired report download -> 404", gone.status === 404);
const badFormat = await call("GET", "/api/admin/day-records/download?id=2&format=pdf", { token });
check("bad format -> 400", badFormat.status === 400);

console.log("download all + close day stamps expiry");
await call("POST", "/api/order", { body: { table: 1, items: [{ id: "masala-chai", qty: 1 }] } });
const close = await call("POST", "/api/admin/close-day", { token, body: {} });
const expiresInDays = (Date.parse(close.data.record.expiresAt) - Date.parse(close.data.record.closedAt)) / DAY;
check("new report auto-deletes in exactly 7 days",
  close.status === 200 && Math.abs(expiresInDays - 7) < 0.01);
check("new report id does not collide after deletions", close.data.record.id === 3);
const allCsv = await call("GET", "/api/admin/day-records/download?all=1&format=csv", { token });
check("download-all CSV has both kept days",
  allCsv.status === 200 && allCsv.text.includes("daily") === false &&
  (allCsv.text.match(/Auto-deletes after/g) || []).length >= 1 &&
  allCsv.text.includes(",200,") && allCsv.text.includes("Masala Chai"));
const allDocx = await call("GET", "/api/admin/day-records/download?all=1&format=docx", { token });
check("download-all DOCX has both kept days, expired excluded",
  allDocx.status === 200 &&
  /daily-reports-all\.docx/.test(allDocx.headers.get("content-disposition")) &&
  (allDocx.text.match(/Daily report —/g) || []).length === 2 &&
  allDocx.text.includes("Masala Chai"));
const defaultDocx = await call("GET", "/api/admin/day-records/download?all=1", { token });
check("no format defaults to DOCX (primary)",
  defaultDocx.status === 200 &&
  /wordprocessingml\.document/.test(defaultDocx.headers.get("content-type")));

console.log(`\nAll ${passed} day-report checks passed.`);
