// Shared API handler (Web Request -> Response), used by both the Vercel
// serverless function (api/[...path].mjs) and the Netlify Function
// (netlify/functions/api.mjs).
// Public (customer, via table QR):  GET /api/menu, POST /api/order,
//                                   GET /api/order/:id?token=...
// Admin (password login on homepage): POST /api/admin/login,
//   GET /api/admin/state, POST /api/admin/order-status,
//   POST /api/admin/bill-generate, POST /api/admin/bill-pay,
//   POST /api/admin/photo, POST /api/admin/photo-remove
// Public photo bytes: GET /api/photo/:itemId (admin-uploaded override)
import { getMenu } from "./sheet-menu.mjs";
import { loadState, saveState, savePhoto, loadPhoto, deletePhoto } from "./store.mjs";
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
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    req.headers.get("x-nf-client-connection-ip") ||
    "unknown"
  );
}

function isAdmin(req) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return verifySession(token);
}

async function readJson(req) {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

function publicOrder(order) {
  const { tokenHash, ...rest } = order;
  return rest;
}

export default async function handler(req, context) {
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
      const photos = state.photos || {};
      const menu = items.map((item) =>
        photos[item.id]
          ? { ...item, photo_url: `/api/photo/${item.id}?v=${photos[item.id].updatedAt}`, photoUploaded: true }
          : { ...item, photoUploaded: false }
      );
      return json(200, { restaurant: "The Urban Fork", sample: source !== "sheet", menuSource: source, tableCount: TABLE_COUNT, menu });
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

      const table = Number(body.table);
      if (!Number.isInteger(table) || table < 1 || table > TABLE_COUNT) {
        return json(400, { error: "Invalid table number." });
      }
      if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 50) {
        return json(400, { error: "Your cart is empty." });
      }

      // Re-price everything server-side from the current menu (Google
      // Sheet when connected, else built-in); ignore client prices.
      const { items: menuItems } = await getMenu();
      const menuById = Object.fromEntries(menuItems.map((m) => [m.id, m]));
      const items = [];
      let total = 0;
      for (const raw of body.items) {
        const dish = menuById[raw?.id];
        const qty = Number(raw?.qty);
        if (!dish || dish.available === false || !Number.isInteger(qty) || qty < 1 || qty > 20) {
          return json(400, { error: "One of the items is not available." });
        }
        items.push({ id: dish.id, name: dish.name, price: dish.price, qty });
        total += dish.price * qty;
      }
      const note = typeof body.note === "string" ? body.note.slice(0, 200).trim() : "";

      const state = await loadState();

      // One running bill per table until it is generated and paid.
      let bill = state.bills.find((b) => b.table === table && b.status !== "paid");
      if (bill && bill.status === "billed") {
        return json(409, {
          error: "The bill for this table has already been generated. Please pay at the counter — new orders start after payment.",
        });
      }
      if (!bill) {
        bill = {
          id: ++state.seq.bill,
          table,
          orderIds: [],
          total: 0,
          status: "open",
          createdAt: new Date().toISOString(),
          billedAt: null,
          paidAt: null,
        };
        state.bills.push(bill);
      }

      const token = newCustomerToken();
      const order = {
        id: ++state.seq.order,
        table,
        billId: bill.id,
        items,
        total,
        note,
        status: "placed", // placed -> preparing -> served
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
        });
      }

      if (method === "POST" && path === "/admin/order-status") {
        const body = await readJson(req);
        const allowed = ["placed", "preparing", "served"];
        if (!allowed.includes(body?.status)) return json(400, { error: "Invalid status." });
        const state = await loadState();
        const order = state.orders.find((o) => o.id === Number(body.orderId));
        if (!order) return json(404, { error: "Order not found." });
        order.status = body.status;
        await saveState(state);
        return json(200, { order: publicOrder(order) });
      }

      if (method === "POST" && path === "/admin/bill-generate") {
        const body = await readJson(req);
        const state = await loadState();
        const bill = state.bills.find((b) => b.id === Number(body?.billId));
        if (!bill || bill.status === "paid") return json(404, { error: "Bill not found." });
        bill.status = "billed";
        bill.billedAt = new Date().toISOString();
        await saveState(state);
        return json(200, { bill });
      }

      if (method === "POST" && path === "/admin/bill-pay") {
        const body = await readJson(req);
        const state = await loadState();
        const bill = state.bills.find((b) => b.id === Number(body?.billId));
        if (!bill || bill.status === "paid") return json(404, { error: "Bill not found." });
        bill.status = "paid";
        bill.paidAt = new Date().toISOString();
        await saveState(state);
        // Table is now free: the next order starts a fresh bill.
        return json(200, { bill });
      }

      // Shopkeeper photo upload: phone gallery/camera -> resized JPEG
      // (base64) -> stored override that beats the sheet photo_url.
      if (method === "POST" && path === "/admin/photo") {
        const body = await readJson(req);
        const itemId = typeof body?.itemId === "string" ? body.itemId : "";
        const { items } = await getMenu();
        if (!items.some((m) => m.id === itemId)) return json(404, { error: "Menu item not found." });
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
        await deletePhoto(itemId);
        const state = await loadState();
        if (state.photos) delete state.photos[itemId];
        await saveState(state);
        return json(200, { ok: true });
      }

      return json(404, { error: "Not found." });
    }

    return json(404, { error: "Not found." });
  } catch (err) {
    console.error("api error", err);
    return json(500, { error: "Something went wrong. Please try again." });
  }
}
