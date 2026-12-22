// Call waiter + admin menu editor + security checks (in-memory storage).
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
delete process.env.GOOGLE_SHEET_ID;
process.env.TABLE_COUNT = "8";

const { default: handler } = await import("../lib/handler.mjs");
const { __resetMemory } = await import("../lib/store.mjs");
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
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

console.log("security: every admin endpoint needs a session");
for (const [method, path, body] of [
  ["GET", "/api/admin/state"],
  ["GET", "/api/admin/menu"],
  ["POST", "/api/admin/order-status", { orderId: 1, status: "served" }],
  ["POST", "/api/admin/bill-generate", { billId: 1 }],
  ["POST", "/api/admin/bill-pay", { billId: 1 }],
  ["POST", "/api/admin/photo", { itemId: "paneer-tikka", image: "AAAA" }],
  ["POST", "/api/admin/photo-remove", { itemId: "paneer-tikka" }],
  ["POST", "/api/admin/waiter-done", { callId: 1 }],
  ["POST", "/api/admin/menu-item", { itemId: "paneer-tikka", price: 1 }],
  ["POST", "/api/admin/menu-add", { name: "Hack Dish", price: 1 }],
  ["POST", "/api/admin/menu-delete", { itemId: "paneer-tikka" }],
  ["POST", "/api/admin/menu-restore", { itemId: "paneer-tikka" }],
]) {
  const r = await call(method, path, { body });
  check(`unauth ${method} ${path} -> 401`, r.status === 401);
  const forged = await call(method, path, { body, token: "forged.token" });
  check(`forged token ${method} ${path} -> 401`, forged.status === 401);
}

const login = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" } });
const token = login.data.token;
check("admin login works", login.status === 200 && Boolean(token));

console.log("call waiter");
const badCall = await call("POST", "/api/table/99/call-waiter", { body: {} });
check("invalid table call rejected", badCall.status === 400);
const c1 = await call("POST", "/api/table/3/call-waiter", { body: {} });
check("table 3 calls waiter", c1.status === 201 && c1.data.call.table === 3);
const c2 = await call("POST", "/api/table/3/call-waiter", { body: {} });
check("second call within 60s rate-limited (429)", c2.status === 429);
const cOther = await call("POST", "/api/table/4/call-waiter", { body: {} });
check("another table can still call", cOther.status === 201);
let state = await call("GET", "/api/admin/state", { token });
check("admin sees 2 pending waiter calls", state.data.waiterCalls.length === 2);
const done = await call("POST", "/api/admin/waiter-done", { token, body: { callId: c1.data.call.id } });
check("admin marks call done", done.status === 200);
state = await call("GET", "/api/admin/state", { token });
check("done call leaves pending list", state.data.waiterCalls.length === 1 && state.data.waiterCalls[0].table === 4);

console.log("admin menu editor");
for (const price of [-5, 0, "abc", 100001, 10.5, null]) {
  const r = await call("POST", "/api/admin/menu-item", { token, body: { itemId: "paneer-tikka", price } });
  check(`invalid price ${JSON.stringify(price)} rejected`, r.status === 400);
}
const priceUp = await call("POST", "/api/admin/menu-item", { token, body: { itemId: "paneer-tikka", price: 319 } });
check("admin changes price", priceUp.status === 200 && priceUp.data.price === 319);
let menu = await call("GET", "/api/menu");
check("customer menu shows new price", menu.data.menu.find((m) => m.id === "paneer-tikka").price === 319);
const ord = await call("POST", "/api/order", { body: { table: 1, items: [{ id: "paneer-tikka", qty: 1, price: 1 }] } });
check("order re-priced with admin price (319), client price ignored", ord.status === 201 && ord.data.order.total === 319);

const soldOut = await call("POST", "/api/admin/menu-item", { token, body: { itemId: "masala-dosa", available: false } });
check("admin marks sold out", soldOut.status === 200);
const ordSold = await call("POST", "/api/order", { body: { table: 1, items: [{ id: "masala-dosa", qty: 1 }] } });
check("sold-out item cannot be ordered", ordSold.status === 400);

const xssName = `<script>alert(1)</script> Noodles`;
const add = await call("POST", "/api/admin/menu-add", {
  token,
  body: { name: xssName, price: 199, category: "Chinese <b>", veg: true, description: `<img src=x onerror=alert(2)>` },
});
check("admin adds new item (XSS payload stored as plain text)", add.status === 201 && add.data.item.name === xssName);
menu = await call("GET", "/api/menu");
const added = menu.data.menu.find((m) => m.id === add.data.item.id);
check("added item on customer menu with category/veg", added && added.category === "Chinese <b>" && added.veg === true && added.price === 199);
const ordAdded = await call("POST", "/api/order", { body: { table: 2, items: [{ id: added.id, qty: 2 }] } });
check("added item orderable at admin price", ordAdded.status === 201 && ordAdded.data.order.total === 398);
const badAdd = await call("POST", "/api/admin/menu-add", { token, body: { name: "X", price: -1 } });
check("add with bad name/price rejected", badAdd.status === 400);
const longName = await call("POST", "/api/admin/menu-add", { token, body: { name: "A".repeat(200), price: 100 } });
check("over-long name truncated to 80", longName.status === 201 && longName.data.item.name.length === 80);

const delSheet = await call("POST", "/api/admin/menu-delete", { token, body: { itemId: "veg-biryani" } });
check("admin deletes sheet item (hidden)", delSheet.status === 200);
menu = await call("GET", "/api/menu");
check("deleted item gone from customer menu", !menu.data.menu.some((m) => m.id === "veg-biryani"));
const adminMenu = await call("GET", "/api/admin/menu", { token });
check("admin menu still lists hidden item for restore",
  adminMenu.data.menu.find((m) => m.id === "veg-biryani")?.hidden === true);
const restore = await call("POST", "/api/admin/menu-restore", { token, body: { itemId: "veg-biryani" } });
check("admin restores item", restore.status === 200);
menu = await call("GET", "/api/menu");
check("restored item back on customer menu", menu.data.menu.some((m) => m.id === "veg-biryani"));

const delAdded = await call("POST", "/api/admin/menu-delete", { token, body: { itemId: added.id } });
check("admin deletes added item", delAdded.status === 200);
menu = await call("GET", "/api/menu");
check("added item gone everywhere", !menu.data.menu.some((m) => m.id === added.id));

console.log("xss rendering guards in client code");
import { readFileSync } from "node:fs";
const tableJs = readFileSync(new URL("../public/table.js", import.meta.url), "utf8");
const adminJs = readFileSync(new URL("../public/admin.js", import.meta.url), "utf8");
check("customer page escapes name/desc/category", tableJs.includes("esc(d.name)") && tableJs.includes("esc(categoryOf(d))"));
check("admin page escapes item/order names", adminJs.includes("esc(item.name)") && adminJs.includes("esc(i.name)"));
check("no inline event handlers (CSP-safe)", !tableJs.includes("onerror=") && !readFileSync(new URL("../public/index.html", import.meta.url), "utf8").includes("onclick="));
check("no password/secret in client code", !/ADMIN_PASSWORD|SESSION_SECRET/.test(tableJs + adminJs));

console.log(`\nAll ${passed} admin-menu/waiter/security checks passed.`);

// ---- close day (separate state via fresh orders already placed above) ----
console.log("close day");
const unauthClose = await call("POST", "/api/admin/close-day", { body: {} });
check("unauth close-day -> 401", unauthClose.status === 401);
const unauthRecords = await call("GET", "/api/admin/day-records");
check("unauth day-records -> 401", unauthRecords.status === 401);
const before = await call("GET", "/api/admin/state", { token });
const expectedSales = before.data.orders.reduce((s, o) => s + o.total, 0);
const close = await call("POST", "/api/admin/close-day", { token, body: {} });
check("close day saves record with totals",
  close.status === 200 && close.data.record.totalOrders === before.data.orders.length &&
  close.data.record.totalSales === expectedSales && /^\d{4}-\d{2}-\d{2}$/.test(close.data.record.date) &&
  close.data.record.itemsSold.length > 0 && Object.keys(close.data.record.perTable).length > 0);
const after = await call("GET", "/api/admin/state", { token });
check("active orders/bills/calls cleared", after.data.orders.length === 0 && after.data.bills.length === 0 && after.data.waiterCalls.length === 0);
const records = await call("GET", "/api/admin/day-records", { token });
check("day record viewable in admin list", records.data.records.length === 1 && records.data.records[0].totalSales === expectedSales);
const menuAfter = await call("GET", "/api/menu");
check("menu survives close day (admin price kept)", menuAfter.data.menu.find((m) => m.id === "paneer-tikka").price === 319);
const freshOrder = await call("POST", "/api/order", { body: { table: 1, items: [{ id: "masala-chai", qty: 1 }] } });
check("new day ordering works fresh", freshOrder.status === 201 && freshOrder.data.billTotal === 49);
console.log(`close-day checks done (total suite now ${passed})`);

// ---- GST ----
console.log("gst");
const unauthGst = await call("POST", "/api/admin/settings", { body: { gstPercent: 5 } });
check("unauth GST setting -> 401", unauthGst.status === 401);
for (const bad of [-1, 29, "abc"]) {
  const r = await call("POST", "/api/admin/settings", { token, body: { gstPercent: bad } });
  check(`invalid GST ${JSON.stringify(bad)} rejected`, r.status === 400);
}
const setGst = await call("POST", "/api/admin/settings", { token, body: { gstPercent: 5 } });
check("admin sets GST 5%", setGst.status === 200 && setGst.data.gstPercent === 5);
const menuGst = await call("GET", "/api/menu");
check("customer menu exposes GST %", menuGst.data.gstPercent === 5);
const gstOrder = await call("POST", "/api/order", { body: { table: 2, items: [{ id: "masala-chai", qty: 2 }] } });
check("order includes GST server-side (98 + 5 = 103)",
  gstOrder.status === 201 && gstOrder.data.order.subtotal === 98 &&
  gstOrder.data.order.gstAmount === 5 && gstOrder.data.order.total === 103 && gstOrder.data.billTotal === 103);
const close2 = await call("POST", "/api/admin/close-day", { token, body: {} });
check("day record includes GST collected", close2.data.record.gstCollected >= 5);
const resetGst = await call("POST", "/api/admin/settings", { token, body: { gstPercent: 0 } });
check("GST reset to 0", resetGst.status === 200 && resetGst.data.gstPercent === 0);
console.log(`gst checks done (total suite now ${passed})`);
console.log("reset");
const unauthReset = await call("POST", "/api/admin/reset", { body: {} });
check("unauth reset -> 401", unauthReset.status === 401);
const reset = await call("POST", "/api/admin/reset", { token, body: {} });
check("admin reset ok", reset.status === 200);
const menuReset = await call("GET", "/api/menu");
check("menu back to sheet/builtin prices, GST 0",
  menuReset.data.gstPercent === 0 && menuReset.data.menu.find((m) => m.id === "paneer-tikka").price === 299);
const stateReset = await call("GET", "/api/admin/state", { token });
check("orders cleared by reset", stateReset.data.orders.length === 0 && stateReset.data.bills.length === 0);
