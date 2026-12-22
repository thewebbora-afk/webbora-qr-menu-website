// Menu-photo upload flow: unauth rejected, admin uploads override the
// sheet photo, customers can fetch bytes, remove reverts.
// Run: npm test (in-memory storage)
process.env.QR_STORAGE = "memory";
process.env.ADMIN_PASSWORD = "test-admin-password";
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

async function call(method, path, { body, token } = {}) {
  const req = new Request(`https://example.vercel.app${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handler(req, { ip: "1.2.3.4" });
  return res;
}

// Minimal JPEG-looking payload (SOI magic + padding); server checks magic/size.
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
const image = jpeg.toString("base64");

console.log("menu photos");
const unauth = await call("POST", "/api/admin/photo", { body: { itemId: "paneer-tikka", image } });
check("unauthenticated upload rejected (401)", unauth.status === 401);

const login = await (await call("POST", "/api/admin/login", { body: { password: "test-admin-password" } })).json();
const token = login.token;
check("admin login works", Boolean(token));

const badItem = await call("POST", "/api/admin/photo", { token, body: { itemId: "no-such-dish", image } });
check("unknown item rejected (404)", badItem.status === 404);

const notJpeg = await call("POST", "/api/admin/photo", {
  token,
  body: { itemId: "paneer-tikka", image: Buffer.alloc(500, 1).toString("base64") },
});
check("non-JPEG rejected (400)", notJpeg.status === 400);

const up = await call("POST", "/api/admin/photo", { token, body: { itemId: "paneer-tikka", image } });
const upData = await up.json();
check("admin upload accepted", up.status === 200 && upData.photo_url.startsWith("/api/photo/paneer-tikka?v="));

const menu = await (await call("GET", "/api/menu")).json();
const dish = menu.menu.find((m) => m.id === "paneer-tikka");
check("menu returns uploaded photo overriding sheet", dish.photoUploaded === true && dish.photo_url === upData.photo_url);
check("other items untouched", menu.menu.find((m) => m.id === "masala-dosa").photoUploaded === false);

const photoRes = await call("GET", upData.photo_url);
const bytes = new Uint8Array(await photoRes.arrayBuffer());
check(
  "customers can fetch photo bytes with cache headers",
  photoRes.status === 200 &&
    photoRes.headers.get("content-type") === "image/jpeg" &&
    /immutable/.test(photoRes.headers.get("cache-control") || "") &&
    bytes.length === jpeg.length &&
    bytes[0] === 0xff && bytes[1] === 0xd8
);

const unauthRemove = await call("POST", "/api/admin/photo-remove", { body: { itemId: "paneer-tikka" } });
check("unauthenticated remove rejected (401)", unauthRemove.status === 401);

const rm = await call("POST", "/api/admin/photo-remove", { token, body: { itemId: "paneer-tikka" } });
check("admin remove accepted", rm.status === 200);
const menu2 = await (await call("GET", "/api/menu")).json();
const dish2 = menu2.menu.find((m) => m.id === "paneer-tikka");
check("remove reverts to sheet/builtin photo", dish2.photoUploaded === false && !dish2.photo_url.startsWith("/api/photo/"));
const gone = await call("GET", "/api/photo/paneer-tikka");
check("removed photo bytes gone (404)", gone.status === 404);

console.log(`\nAll ${passed} photo checks passed.`);
