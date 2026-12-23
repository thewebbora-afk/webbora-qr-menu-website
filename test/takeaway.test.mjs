// Takeaway QR flow: /takeaway orders have no table, each is its own
// immediately-billed GST bill (no order-more / running bill), and show in
// admin Live orders labelled TAKEAWAY. Table flow must stay unchanged.
// Run: npm test (in-memory storage)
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

const login = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" } });
const token = login.data.token;
await call("POST", "/api/admin/settings", { token, body: { gstPercent: 5 } });

console.log("takeaway order + GST bill");
console.log("takeaway contact-number authentication");
const noNumber = await call("POST", "/api/order", { body: { takeaway: true, items: [{ id: "paneer-tikka", qty: 1 }] } });
check("takeaway order without contact number is rejected", noNumber.status === 400 && /mobile number/.test(noNumber.data.error));
for (const bad of ["12345", "1234567890", "5876543210", "abcdefghij", "+91 1234567890", "98765432101"]) {
  const r = await call("POST", "/api/order", { body: { takeaway: true, contactNumber: bad, items: [{ id: "paneer-tikka", qty: 1 }] } });
  check(`invalid contact number rejected: ${bad}`, r.status === 400);
}

const t1 = await call("POST", "/api/order", { body: { takeaway: true, contactNumber: "98765 43210", items: [{ id: "paneer-tikka", qty: 2 }] } });
check("contact number stored in canonical +91 form on order",
  t1.status === 201 && t1.data.order.contactNumber === "+919876543210");
check("takeaway order placed with order number, no table",
  t1.status === 201 && t1.data.order.id >= 1 && t1.data.order.type === "takeaway" && t1.data.order.table === null);
check("GST bill maths: subtotal 598 + GST 5% (30) = 628",
  t1.data.order.subtotal === 598 && t1.data.order.gstPercent === 5 &&
  t1.data.order.gstAmount === 30 && t1.data.order.total === 628 && t1.data.billTotal === 628);

const t2 = await call("POST", "/api/order", { body: { takeaway: true, contactNumber: "+91-98120-12345", items: [{ id: "masala-chai", qty: 1 }] } });
check("+91-prefixed contact number accepted and normalised",
  t2.status === 201 && t2.data.order.contactNumber === "+919812012345");
check("second takeaway order gets its OWN bill (no running bill / order-more)",
  t2.status === 201 && t2.data.order.billId !== t1.data.order.billId && t2.data.order.id !== t1.data.order.id);

const own = await call("GET", `/api/order/${t1.data.order.id}?token=${t1.data.token}`);
check("takeaway customer can view own order with token", own.status === 200 && own.data.order.type === "takeaway");

console.log("admin sees TAKEAWAY; table flow unchanged");
const tableOrder = await call("POST", "/api/order", { body: { table: 3, items: [{ id: "veg-biryani", qty: 1 }] } });
check("table order still works with running bill, no contact number needed",
  tableOrder.status === 201 && tableOrder.data.order.type === "table" && tableOrder.data.order.table === 3 &&
  tableOrder.data.order.contactNumber === null);

const state = await call("GET", "/api/admin/state", { token });
const takeawayOrders = state.data.orders.filter((o) => o.type === "takeaway");
check("admin Live orders contain both takeaway orders with numbers",
  takeawayOrders.length === 2 && takeawayOrders.every((o) => o.table === null && o.id >= 1));
check("admin sees contact numbers to call and confirm",
  takeawayOrders.map((o) => o.contactNumber).sort().join(",") === "+919812012345,+919876543210");
const takeawayBills = state.data.bills.filter((b) => b.type === "takeaway");
check("takeaway bills are billed immediately, one per order, with contact number",
  takeawayBills.length === 2 && takeawayBills.every((b) => b.status === "billed" && b.orderIds.length === 1 && /^\+91[6-9]\d{9}$/.test(b.contactNumber)));
const tableBill = state.data.bills.find((b) => b.table === 3);
check("table bill still open/running", tableBill && tableBill.status === "open");

console.log("prepared / ready popup flow");
const ready = await call("POST", "/api/admin/order-status", { token, body: { orderId: t1.data.order.id, status: "ready" } });
check("admin can mark takeaway order Prepared (ready + readyAt)",
  ready.status === 200 && ready.data.order.status === "ready" && Boolean(ready.data.order.readyAt));
const ownReady = await call("GET", `/api/order/${t1.data.order.id}?token=${encodeURIComponent(t1.data.token)}`);
check("customer polling own order sees status ready (popup trigger)",
  ownReady.status === 200 && ownReady.data.order.status === "ready");
const tableReady = await call("POST", "/api/admin/order-status", { token, body: { orderId: tableOrder.data.order.id, status: "ready" } });
check("table order cannot be marked prepared", tableReady.status === 400);
const handed = await call("POST", "/api/admin/order-status", { token, body: { orderId: t1.data.order.id, status: "served" } });
check("ready takeaway order can be marked handed over", handed.status === 200 && handed.data.order.status === "served");

const pay = await call("POST", "/api/admin/bill-pay", { token, body: { billId: takeawayBills[0].id } });
check("staff can mark takeaway bill paid at counter", pay.status === 200 && pay.data.bill.status === "paid");

console.log("close day");
const close = await call("POST", "/api/admin/close-day", { token, body: {} });
check("day record buckets takeaway separately from tables",
  close.status === 200 && close.data.record.perTable.TAKEAWAY === 628 + t2.data.order.total &&
  close.data.record.perTable["3"] === tableOrder.data.order.total);
check("day record keeps takeaway contact numbers for call-back",
  close.data.record.takeawayContacts.length === 2 &&
  close.data.record.takeawayContacts.some((c) => c.orderId === t1.data.order.id && c.contactNumber === "+919876543210" && c.total === 628));

console.log(`\nAll ${passed} takeaway checks passed.`);
