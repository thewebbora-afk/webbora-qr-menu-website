// Local flow test: order -> running bill -> generate -> pay -> fresh bill,
// plus admin auth, lockout, customer privacy and the Vercel adapter.
// Run: npm test   (uses in-memory storage; no Vercel/Netlify needed)
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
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

console.log("menu + ordering");
const menu = await call("GET", "/api/menu");
check("menu loads with sample dishes", menu.status === 200 && menu.data.menu.some((m) => m.name === "Paneer Tikka" && m.price === 299));

const o1 = await call("POST", "/api/order", { body: { table: 5, items: [{ id: "paneer-tikka", qty: 2 }], note: "Less spicy" } });
check("order 1 placed for table 5 (2x299=598)", o1.status === 201 && o1.data.order.table === 5 && o1.data.order.total === 598);
check("customer gets a private token, no tokenHash leaked", Boolean(o1.data.token) && !("tokenHash" in o1.data.order));

const o2 = await call("POST", "/api/order", { body: { table: 5, items: [{ id: "masala-dosa", qty: 1 }] } });
check("order 2 adds to same running bill (598+179=777)", o2.status === 201 && o2.data.billTotal === 777 && o2.data.order.billId === o1.data.order.billId);

const tampered = await call("POST", "/api/order", { body: { table: 5, items: [{ id: "butter-chicken", qty: 1, price: 1 }] } });
check("client-sent price ignored, server price used (349)", tampered.data.order.total === 349);

const badTable = await call("POST", "/api/order", { body: { table: 99, items: [{ id: "masala-dosa", qty: 1 }] } });
check("invalid table rejected", badTable.status === 400);

console.log("customer privacy");
const own = await call("GET", `/api/order/${o1.data.order.id}?token=${o1.data.token}`);
check("customer can view own order with token", own.status === 200 && own.data.order.id === o1.data.order.id);
const forged = await call("GET", `/api/order/${o1.data.order.id}?token=forged`);
check("forged token cannot view order", forged.status === 404);
const noAuth = await call("GET", "/api/admin/state");
check("admin state blocked without login", noAuth.status === 401);

console.log("admin auth + lockout");
for (let i = 0; i < 5; i++) await call("POST", "/api/admin/login", { body: { password: "wrong" }, ip: "9.9.9.9" });
const locked = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" }, ip: "9.9.9.9" });
check("5 wrong attempts lock the IP out (even correct password refused)", locked.status === 429);

const login = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" }, ip: "5.5.5.5" });
check("correct password logs in, session token issued", login.status === 200 && Boolean(login.data.token));
const token = login.data.token;

const state = await call("GET", "/api/admin/state", { token });
const bill = state.data.bills.find((b) => b.table === 5 && b.status !== "paid");
check("admin sees table 5 orders with table number", state.data.orders.filter((o) => o.table === 5).length === 3);
check("running bill combines all table 5 orders (598+179+349=1126)", bill && bill.total === 1126 && bill.orderIds.length === 3);

console.log("bill lifecycle");
const gen = await call("POST", "/api/admin/bill-generate", { token, body: { billId: bill.id } });
check("bill generated", gen.status === 200 && gen.data.bill.status === "billed");

const blocked = await call("POST", "/api/order", { body: { table: 5, items: [{ id: "masala-chai", qty: 1 }] } });
check("ordering blocked after bill generated, until paid", blocked.status === 409);

const pay = await call("POST", "/api/admin/bill-pay", { token, body: { billId: bill.id } });
check("bill marked paid", pay.status === 200 && pay.data.bill.status === "paid");

const o3 = await call("POST", "/api/order", { body: { table: 5, items: [{ id: "veg-biryani", qty: 1 }] } });
check("after payment, next order starts a FRESH bill", o3.status === 201 && o3.data.order.billId !== bill.id && o3.data.billTotal === 249);

const status = await call("POST", "/api/admin/order-status", { token, body: { orderId: o3.data.order.id, status: "preparing" } });
check("admin can move order to preparing", status.status === 200 && status.data.order.status === "preparing");

console.log("vercel adapter (api/[...path].mjs)");
const { default: vercelHandler } = await import("../api/[...path].mjs");
async function vercelCall(method, path, body) {
  const payload = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
  const req = {
    method,
    url: path,
    headers: { host: "example.vercel.app", "x-forwarded-proto": "https", "x-forwarded-for": "7.7.7.7", "content-type": "application/json" },
    async *[Symbol.asyncIterator]() { if (payload.length) yield payload; },
  };
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    end(buf) { this.body = buf?.toString("utf8") || ""; },
  };
  await vercelHandler(req, res);
  return { status: res.statusCode, data: JSON.parse(res.body || "{}") };
}
const vMenu = await vercelCall("GET", "/api/menu");
check("vercel adapter serves menu", vMenu.status === 200 && vMenu.data.menu.length > 0);
const vOrder = await vercelCall("POST", "/api/order", { table: 2, items: [{ id: "masala-chai", qty: 2 }] });
check("vercel adapter places order for table 2 (2x49=98)", vOrder.status === 201 && vOrder.data.order.table === 2 && vOrder.data.order.total === 98);
const vLogin = await vercelCall("POST", "/api/admin/login", { password: "test-admin-password" });
check("vercel adapter admin login works", vLogin.status === 200 && Boolean(vLogin.data.token));

console.log(`\nAll ${passed} checks passed.`);
