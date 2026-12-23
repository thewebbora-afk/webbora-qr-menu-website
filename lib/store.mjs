// Storage abstraction — one JSON document holding orders/bills/loginGuard.
//
// Production on Vercel: Vercel Blob PRIVATE store (pathname "state.json").
//   Connect a *private* Blob store to the Vercel project; Vercel injects
//   BLOB_READ_WRITE_TOKEN (and/or BLOB_STORE_ID + OIDC). Private access is
//   deliberate: the state contains customer orders, so it must never sit at
//   a public, guessable URL.
// Production on Netlify (kept working): Netlify Blobs, key "state".
// Local/test: in-memory fallback (QR_STORAGE=memory, or no blob credentials).
//
// NOTE: the whole state is one JSON document, which is fine for a sample /
// single-restaurant demo. A high-volume production system should move to a
// real database with per-row writes to avoid write contention.

const EMPTY_STATE = () => ({
  seq: { order: 0, bill: 0, call: 0 },
  orders: [], // {id, table, billId, items:[{id,name,price,qty}], total, note, status, tokenHash, createdAt}
  bills: [], // {id, table, orderIds:[], total, status: open|billed|paid, createdAt, billedAt, paidAt}
  loginGuard: {}, // ip -> {fails, lockedUntil}
  photos: {}, // itemId -> {updatedAt} uploaded menu-photo overrides (bytes stored separately)
  waiterCalls: [], // {id, table, createdAt, status: pending|done, doneAt}
  callGuard: {}, // table -> last call-waiter timestamp (rate limit)
  rateGuard: {}, // key -> {count, windowStart} (order rate limit)
  menuOverrides: {}, // itemId -> {price?, available?} admin edits over sheet menu
  menuAdded: [], // full items added from admin (sheet stays the base)
  menuHidden: [], // itemIds hidden/deleted from admin (sheet items)
  dayRecords: [], // closed-day summaries
  settings: { gstPercent: 0 }, // admin settings (GST %)
});

const VERCEL_PATHNAME = "qr-menu-website/state.json";

// Optimistic concurrency: every load remembers the blob ETag (or memory
// version) it read; save writes conditionally (ifMatch). If another
// request saved in between, save throws StateConflictError and the
// handler retries the whole request on fresh state — concurrent orders
// can no longer overwrite (lose) each other.
export class StateConflictError extends Error {
  constructor(detail) { super("state conflict: "+detail); this.name = "StateConflictError"; this.detail=detail; }
}
const stateVersions = new WeakMap(); // state object -> etag/version read
let memoryVersion = 0;

let memoryState = null;
let memoryPhotos = new Map(); // itemId -> Uint8Array (local/test)
let backendPromise = null;

function vercelBlobConfigured() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

async function getBackend() {
  if (process.env.QR_STORAGE === "memory") return null;
  if (!backendPromise) {
    backendPromise = (async () => {
      if (vercelBlobConfigured()) {
        const { put, get, del } = await import("@vercel/blob");
        return { kind: "vercel", put, get, del };
      }
      if (process.env.NETLIFY) {
        try {
          const { getStore } = await import("@netlify/blobs");
          return { kind: "netlify", store: getStore({ name: "qr-menu-website", consistency: "strong" }) };
        } catch {
          return null;
        }
      }
      return null; // local/test -> memory
    })();
  }
  return backendPromise;
}

export async function loadState() {
  const backend = await getBackend();
  if (backend?.kind === "vercel") {
    // useCache:false = consistent read, always reflects the latest write
    // (important: an order placed seconds ago must show in admin).
    const result = await backend.get(VERCEL_PATHNAME, { access: "private", useCache: false });
    if (!result || result.statusCode === 404 || !result.stream) return EMPTY_STATE();
    const raw = await new Response(result.stream).json().catch(() => null);
    if (raw && typeof raw === "object") {
      const state = { ...EMPTY_STATE(), ...raw };
      if (result.blob?.etag) stateVersions.set(state, result.blob.etag);
      return state;
    }
    return EMPTY_STATE();
  }
  if (backend?.kind === "netlify") {
    try {
      const raw = await backend.store.get("state", { type: "json" });
      if (raw && typeof raw === "object") return { ...EMPTY_STATE(), ...raw };
    } catch {
      /* fall through to empty */
    }
    return EMPTY_STATE();
  }
  if (!memoryState) memoryState = EMPTY_STATE();
  const state = structuredClone(memoryState);
  stateVersions.set(state, memoryVersion);
  return state;
}

export async function saveState(state) {
  const backend = await getBackend();
  if (backend?.kind === "vercel") {
    const etag = stateVersions.get(state);
    try {
      const result = await backend.put(VERCEL_PATHNAME, JSON.stringify(state), {
        access: "private",
        allowOverwrite: true,
        addRandomSuffix: false,
        contentType: "application/json",
        ...(etag ? { ifMatch: etag } : {}),
      });
      if (result?.etag) stateVersions.set(state, result.etag);
    } catch (err) {
      const msg = `${err?.name || ""} ${err?.message || ""} ${err?.status || err?.statusCode || ""}`;
      if (etag && /precondition|conflict|412|409|etag|if-match/i.test(msg)) throw new StateConflictError(msg+" etag="+etag);
      throw err;
    }
    return;
  }
  if (backend?.kind === "netlify") {
    await backend.store.setJSON("state", state);
    return;
  }
  const version = stateVersions.get(state);
  if (version !== undefined && version !== memoryVersion) throw new StateConflictError();
  memoryState = structuredClone(state);
  memoryVersion += 1;
  stateVersions.set(state, memoryVersion);
}

// Test helper: wipe the in-memory state.
export function __resetMemory() {
  memoryState = null;
  memoryPhotos = new Map();
}

// ---- Menu photo bytes (uploaded by admin, served to customers) ----
// Kept out of the state JSON so orders stay light. Same private Blob
// store; customers only ever see bytes via GET /api/photo/:itemId.
const photoPathname = (itemId) => `qr-menu-website/photos/${itemId}.jpg`;

export async function savePhoto(itemId, bytes) {
  const backend = await getBackend();
  if (backend?.kind === "vercel") {
    await backend.put(photoPathname(itemId), Buffer.from(bytes), {
      access: "private",
      allowOverwrite: true,
      addRandomSuffix: false,
      contentType: "image/jpeg",
    });
    return;
  }
  if (backend?.kind === "netlify") {
    await backend.store.set(`photo:${itemId}`, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    return;
  }
  memoryPhotos.set(itemId, new Uint8Array(bytes));
}

export async function loadPhoto(itemId) {
  const backend = await getBackend();
  if (backend?.kind === "vercel") {
    const result = await backend.get(photoPathname(itemId), { access: "private", useCache: false });
    if (!result || result.statusCode === 404 || !result.stream) return null;
    return new Uint8Array(await new Response(result.stream).arrayBuffer());
  }
  if (backend?.kind === "netlify") {
    try {
      const raw = await backend.store.get(`photo:${itemId}`, { type: "arrayBuffer" });
      return raw ? new Uint8Array(raw) : null;
    } catch {
      return null;
    }
  }
  return memoryPhotos.get(itemId) || null;
}

export async function deletePhoto(itemId) {
  const backend = await getBackend();
  if (backend?.kind === "vercel") {
    try { await backend.del(photoPathname(itemId)); } catch { /* already gone */ }
    return;
  }
  if (backend?.kind === "netlify") {
    try { await backend.store.delete(`photo:${itemId}`); } catch { /* already gone */ }
    return;
  }
  memoryPhotos.delete(itemId);
}
