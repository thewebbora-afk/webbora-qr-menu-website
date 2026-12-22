// Google Sheet menu tests: CSV parser, sheet-priced ordering (mocked
// fetch), sold-out handling, and built-in fallback when sheet is down.
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
process.env.TABLE_COUNT = "8";

const { parseCsv, parseSheetMenu, parsePrice, parseAvailable, getMenu, __resetSheetCache } =
  await import("../lib/sheet-menu.mjs");
const { default: handler } = await import("../lib/handler.mjs");
const { __resetMemory } = await import("../lib/store.mjs");
__resetMemory();

let passed = 0;
function check(name, cond) {
  if (!cond) throw new Error(`FAILED: ${name}`);
  passed++;
  console.log(`  ok - ${name}`);
}

console.log("csv parser");
const rows = parseCsv('id,name,price,description\nx,"Paneer, Special","₹1,299","Say ""hi"", then eat"\r\ny,Chai,49,Hot\n');
check("quoted commas + escaped quotes + CRLF", rows[1][1] === "Paneer, Special" && rows[1][3] === 'Say "hi", then eat' && rows[2][1] === "Chai");
check("price parsing ₹/commas/Rs", parsePrice("₹1,299") === 1299 && parsePrice("Rs. 250") === 250 && parsePrice("99.6") === 100);
check("available flags", parseAvailable("yes") && !parseAvailable("Sold Out") && !parseAvailable("no") && parseAvailable("") && parseAvailable(undefined));

const items = parseSheetMenu(
  "Item Name,Rate,Category,Photo,Status\n" +
  'Paneer Tikka,399,Starters,https://example.com/p.jpg,yes\n' +
  "Secret Dish,999,Mains,,sold out\n" +
  "Bad Row,not-a-price,Mains,,yes\n"
);
check("flexible headers, id slugified, bad price row skipped", items.length === 2 && items[0].id === "paneer-tikka" && items[0].price === 399 && items[0].photo_url.endsWith("p.jpg"));
check("sold-out flag parsed", items[1].available === false);

console.log("sheet-driven menu + ordering (mocked fetch)");
const SHEET_CSV =
  "id,name,price,category,description,photo_url,available,veg\n" +
  "paneer-tikka,Paneer Tikka,399,Starters,Sheet price,https://example.com/p.jpg,yes,veg\n" +
  "secret-dish,Secret Dish,999,Mains,Hidden,,no,veg\n";
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = async (url) => {
  fetchCalls++;
  if (!String(url).includes("docs.google.com/spreadsheets/d/TEST_SHEET_ID/")) throw new Error("unexpected url " + url);
  return new Response(SHEET_CSV, { status: 200 });
};
process.env.GOOGLE_SHEET_ID = "TEST_SHEET_ID";
__resetSheetCache();

async function call(method, path, body) {
  const req = new Request(`https://example.vercel.app${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handler(req, { ip: "3.3.3.3" });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const menu = await call("GET", "/api/menu");
check("menu comes from sheet with photo_url", menu.data.menuSource === "sheet" && menu.data.menu[0].price === 399 && menu.data.menu[0].photo_url.includes("example.com"));
const order = await call("POST", "/api/order", { table: 3, items: [{ id: "paneer-tikka", qty: 2, price: 1 }] });
check("order re-priced from SHEET price (2x399=798), client price ignored", order.status === 201 && order.data.order.total === 798);
const soldOut = await call("POST", "/api/order", { table: 3, items: [{ id: "secret-dish", qty: 1 }] });
check("sold-out sheet item cannot be ordered", soldOut.status === 400);
check("sheet fetched once, then cached (~60s)", fetchCalls === 1);

console.log("fallback when sheet unreachable / unset");
__resetSheetCache();
globalThis.fetch = async () => { throw new Error("network down"); };
const fb = await getMenu();
check("unreachable sheet falls back to built-in menu", fb.source === "builtin" && fb.items.some((m) => m.id === "paneer-tikka" && m.price === 299));
const fbOrder = await call("POST", "/api/order", { table: 4, items: [{ id: "masala-dosa", qty: 1 }] });
check("ordering still works on fallback menu (179)", fbOrder.status === 201 && fbOrder.data.order.total === 179);

delete process.env.GOOGLE_SHEET_ID;
__resetSheetCache();
const unset = await getMenu();
check("no GOOGLE_SHEET_ID -> built-in menu", unset.source === "builtin" && unset.items.length >= 16);

globalThis.fetch = realFetch;
console.log(`\nAll ${passed} sheet-menu checks passed.`);
