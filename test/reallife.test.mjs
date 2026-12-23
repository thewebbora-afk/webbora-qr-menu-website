// Real-life conditions regression checks (2026-12-23): duplicate
// orders from double-tap/retry, forward-only order status, double-tap
// bill generate/pay, sold-out naming, merged duplicate lines, and
// close-day double-click. Run: npm test (in-memory storage)
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
process.env.TABLE_COUNT = "8";
delete process.env.GOOGLE_SHEET_ID;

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
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handler(req, { ip });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const login = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" } });
const token = login.data.token;

console.log("duplicate prevention (double-tap / retry)");
const payload = { table: 3, items: [{ id: "masala-chai", qty: 1 }], clientOrderId: "test-dup-0001" };
const dups = await Promise.all([call("POST", "/api/order", { body: payload }),
  call("POST", "/api/order", { body: payload }), call("POST", "/api/order", { body: payload })]);
const dupIds = new Set(dups.map((d) => d.data.order?.id));
check("3 concurrent identical checkouts create exactly 1 order",
  dupIds.size === 1 && dups.every((d) => d.status === 200 || d.status === 201));
const retry = await call("POST", "/api/order", { body: payload });
check("sequential retry returns same order, flagged duplicate",
  retry.status === 200 && retry.data.duplicate === true && retry.data.order.id === [...dupIds][0]);
check("retry token can view the order (lost-response recovery)",
  (await call("GET", `/api/order/${retry.data.order.id}?token=${retry.data.token}`)).status === 200);
let state = await call("GET", "/api/admin/state", { token });
check("admin sees 1 order and bill total charged once (₹49)",
  state.data.orders.length === 1 && state.data.bills[0].total === 49);
const other = await call("POST", "/api/order", { body: { ...payload, clientOrderId: "test-dup-0002" } });
check("different checkout id = a real second order", other.status === 201 && other.data.order.id !== retry.data.order.id);
const wrongTable = await call("POST", "/api/order", { body: { ...payload, table: 4 } });
check("same checkout id on another table is refused", wrongTable.status === 409);

console.log("merged lines + sold-out naming");
const merged = await call("POST", "/api/order", { body: { table: 3, items: [{ id: "butter-naan", qty: 1 }, { id: "butter-naan", qty: 2 }] } });
check("same dish twice merges into one line qty 3",
  merged.status === 201 && merged.data.order.items.length === 1 && merged.data.order.items[0].qty === 3);
await call("POST", "/api/admin/menu-item", { token, body: { itemId: "cold-coffee", available: false } });
const soldOut = await call("POST", "/api/order", { body: { table: 3, items: [{ id: "cold-coffee", qty: 1 }] } });
check("sold-out error names the dish", soldOut.status === 400 && /Cold Coffee/.test(soldOut.data.error));
await call("POST", "/api/admin/menu-item", { token, body: { itemId: "cold-coffee", available: true } });

console.log("forward-only status + double-tap bills");
const oid = other.data.order.id;
check("placed -> preparing", (await call("POST", "/api/admin/order-status", { token, body: { orderId: oid, status: "preparing" } })).status === 200);
check("preparing -> preparing double-tap is a no-op success",
  (await call("POST", "/api/admin/order-status", { token, body: { orderId: oid, status: "preparing" } })).status === 200);
check("preparing -> placed backwards refused",
  (await call("POST", "/api/admin/order-status", { token, body: { orderId: oid, status: "placed" } })).status === 409);
check("preparing -> served", (await call("POST", "/api/admin/order-status", { token, body: { orderId: oid, status: "served" } })).status === 200);
check("served -> placed resurrection refused",
  (await call("POST", "/api/admin/order-status", { token, body: { orderId: oid, status: "placed" } })).status === 409);

state = await call("GET", "/api/admin/state", { token });
const bill = state.data.bills.find((b) => b.table === 3 && b.status !== "paid");
check("bill generate", (await call("POST", "/api/admin/bill-generate", { token, body: { billId: bill.id } })).status === 200);
check("bill generate double-tap success", (await call("POST", "/api/admin/bill-generate", { token, body: { billId: bill.id } })).status === 200);
check("order while bill generated is paused (409)",
  (await call("POST", "/api/order", { body: { table: 3, items: [{ id: "masala-chai", qty: 1 }] } })).status === 409);
check("bill pay", (await call("POST", "/api/admin/bill-pay", { token, body: { billId: bill.id } })).status === 200);
const pay2 = await call("POST", "/api/admin/bill-pay", { token, body: { billId: bill.id } });
check("bill pay double-tap success, not 'Bill not found'", pay2.status === 200 && pay2.data.bill.status === "paid");
check("generate on paid bill refused clearly",
  (await call("POST", "/api/admin/bill-generate", { token, body: { billId: bill.id } })).status === 409);
const fresh = await call("POST", "/api/order", { body: { table: 3, items: [{ id: "masala-chai", qty: 1 }] } });
check("after payment a fresh bill starts", fresh.status === 201 && fresh.data.order.billId !== bill.id);

console.log("close-day double-click");
const close1 = await call("POST", "/api/admin/close-day", { token, body: {} });
const close2 = await call("POST", "/api/admin/close-day", { token, body: {} });
check("second close returns same report, no empty duplicate",
  close1.status === 200 && close2.status === 200 && close2.data.duplicate === true &&
  close2.data.record.id === close1.data.record.id);
const records = await call("GET", "/api/admin/day-records", { token });
check("exactly one day record saved", records.data.records.length === 1);

console.log(`\nAll ${passed} real-life checks passed.`);
