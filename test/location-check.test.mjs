// Location check: TABLE orders only (fake orders from a photographed
// QR far away). Takeaway is never checked. GPS off/denied still orders.
// Run: npm test (in-memory storage)
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
process.env.TABLE_COUNT = "8";
delete process.env.RESTAURANT_LAT; delete process.env.RESTAURANT_LNG;

const { default: handler } = await import("../lib/handler.mjs");
const { __resetMemory } = await import("../lib/store.mjs");
__resetMemory();
let passed = 0;
function check(name, cond) { if (!cond) throw new Error(`FAILED: ${name}`); passed++; console.log(`  ok - ${name}`); }
async function call(method, path, { body, token, ip = "1.2.3.4" } = {}) {
  const req = new Request(`https://example.vercel.app${path}`, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handler(req, { ip });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const CAFE = { lat: 29.6857, lng: 76.9905 };          // Karnal-ish test point
const NEAR = { lat: 29.6862, lng: 76.9910, accuracy: 20 };  // ~75 m away
const FAR = { lat: 29.7073, lng: 76.9905, accuracy: 15 };   // ~2.4 km away
const item = [{ id: "masala-chai", qty: 1 }];

const login = await call("POST", "/api/admin/login", { body: { password: "test-admin-password" } });
const token = login.data.token;

console.log("not set up yet");
let menu = await call("GET", "/api/menu");
check("menu says location check disabled before setup", menu.data.locationCheck.enabled === false);
let o = await call("POST", "/api/order", { body: { table: 1, items: item, location: FAR } });
check("table order still works before setup, marked not-setup",
  o.status === 201 && o.data.order.locationCheck.status === "not-setup");

console.log("admin setup validation");
let r = await call("POST", "/api/admin/settings", { body: { locationCheck: { mode: "warn", radiusMeters: 300, ...CAFE } } });
check("unauthenticated settings rejected", r.status === 401);
r = await call("POST", "/api/admin/settings", { token, body: { locationCheck: { mode: "warn", radiusMeters: 300 } } });
check("warn without cafe location rejected with guidance", r.status === 400 && /Use my current location/.test(r.data.error));
r = await call("POST", "/api/admin/settings", { token, body: { locationCheck: { mode: "bogus", radiusMeters: 300, ...CAFE } } });
check("invalid mode rejected", r.status === 400);
r = await call("POST", "/api/admin/settings", { token, body: { gstPercent: 5 } });
check("GST-only settings save still works (no location clobber)", r.status === 200 && r.data.gstPercent === 5);

console.log("warn mode");
r = await call("POST", "/api/admin/settings", { token, body: { locationCheck: { mode: "warn", radiusMeters: 300, ...CAFE } } });
check("warn mode saved + enabled", r.status === 200 && r.data.locationCheck.enabled === true && r.data.locationCheck.mode === "warn");
menu = await call("GET", "/api/menu");
check("menu enables client location ask, cafe coords NOT exposed",
  menu.data.locationCheck.enabled === true && menu.data.locationCheck.lat === undefined);

o = await call("POST", "/api/order", { body: { table: 2, items: item, location: NEAR } });
check("near table order = at-cafe with distance", o.status === 201 && o.data.order.locationCheck.status === "at-cafe" && o.data.order.locationCheck.distanceMeters < 300);
check("exact customer coords are NOT stored", !JSON.stringify(o.data.order).includes("29.6862"));

o = await call("POST", "/api/order", { body: { table: 3, items: item, location: FAR } });
check("far table order in warn mode still placed, flagged far ~2.4km",
  o.status === 201 && o.data.order.locationCheck.status === "far" &&
  o.data.order.locationCheck.distanceMeters > 2000 && o.data.order.locationCheck.distanceMeters < 2800);

o = await call("POST", "/api/order", { body: { table: 4, items: item } });
check("GPS off/denied table order still placed, not-shared",
  o.status === 201 && o.data.order.locationCheck.status === "not-shared");
o = await call("POST", "/api/order", { body: { table: 4, items: item, location: { lat: "x", lng: null } } });
check("garbage location treated as not-shared, order placed",
  o.status === 201 && o.data.order.locationCheck.status === "not-shared");

console.log("takeaway never checked");
o = await call("POST", "/api/order", { body: { takeaway: true, contactNumber: "9876543210", items: item, location: FAR } });
check("far takeaway order placed, no locationCheck on order",
  o.status === 201 && o.data.order.locationCheck === null);

console.log("block mode");
r = await call("POST", "/api/admin/settings", { token, body: { locationCheck: { mode: "block", radiusMeters: 300 } } });
check("switch to block keeps saved cafe location", r.status === 200 && r.data.locationCheck.enabled === true);
const before = (await call("GET", "/api/admin/state", { token })).data.orders.length;
o = await call("POST", "/api/order", { body: { table: 5, items: item, location: FAR } });
check("far table order blocked with friendly takeaway guidance",
  o.status === 403 && /takeaway QR/.test(o.data.error) && /2\.4 km/.test(o.data.error));
const after = (await call("GET", "/api/admin/state", { token })).data.orders.length;
check("blocked order creates no order/bill", after === before);
o = await call("POST", "/api/order", { body: { table: 5, items: item, location: NEAR } });
check("near table order passes in block mode", o.status === 201 && o.data.order.locationCheck.status === "at-cafe");
o = await call("POST", "/api/order", { body: { table: 6, items: item } });
check("GPS off still orders even in block mode (real customer never missed)",
  o.status === 201 && o.data.order.locationCheck.status === "not-shared");
o = await call("POST", "/api/order", { body: { takeaway: true, contactNumber: "9876543210", items: item, location: FAR } });
check("far takeaway still placed in block mode", o.status === 201 && o.data.order.locationCheck === null);

console.log("off mode + admin view");
r = await call("POST", "/api/admin/settings", { token, body: { locationCheck: { mode: "off", radiusMeters: 300 } } });
check("off mode disables check", r.status === 200 && r.data.locationCheck.enabled === false);
o = await call("POST", "/api/order", { body: { table: 7, items: item, location: FAR } });
check("far table order in off mode = off verdict", o.status === 201 && o.data.order.locationCheck.status === "off");
const state = await call("GET", "/api/admin/state", { token });
check("admin state carries location config + per-order verdicts",
  state.data.locationCheck.mode === "off" &&
  state.data.orders.some((x) => x.locationCheck?.status === "far") &&
  state.data.orders.filter((x) => x.type === "takeaway").every((x) => x.locationCheck === null));

console.log(`\nAll ${passed} location-check checks passed.`);
