// Storage abstraction.
// Production (Netlify): Netlify Blobs — one JSON document under key "state".
// Local/test: in-memory fallback (set QR_STORAGE=memory, or Blobs unavailable).
//
// NOTE: the whole state is one JSON document, which is fine for a sample /
// single-restaurant demo. A high-volume production system should move to a
// real database with per-row writes to avoid write contention.

const EMPTY_STATE = () => ({
  seq: { order: 0, bill: 0 },
  orders: [], // {id, table, billId, items:[{id,name,price,qty}], total, note, status, tokenHash, createdAt}
  bills: [], // {id, table, orderIds:[], total, status: open|billed|paid, createdAt, billedAt, paidAt}
  loginGuard: {}, // ip -> {fails, lockedUntil}
});

let memoryState = null;
let blobStorePromise = null;

async function getBlobStore() {
  if (process.env.QR_STORAGE === "memory") return null;
  if (!blobStorePromise) {
    blobStorePromise = (async () => {
      try {
        const { getStore } = await import("@netlify/blobs");
        return getStore({ name: "qr-menu-website", consistency: "strong" });
      } catch {
        return null; // package/runtime unavailable (local test) -> memory
      }
    })();
  }
  return blobStorePromise;
}

export async function loadState() {
  const store = await getBlobStore();
  if (store) {
    try {
      const raw = await store.get("state", { type: "json" });
      if (raw && typeof raw === "object") return { ...EMPTY_STATE(), ...raw };
    } catch {
      /* fall through to empty */
    }
    return EMPTY_STATE();
  }
  if (!memoryState) memoryState = EMPTY_STATE();
  return structuredClone(memoryState);
}

export async function saveState(state) {
  const store = await getBlobStore();
  if (store) {
    await store.setJSON("state", state);
    return;
  }
  memoryState = structuredClone(state);
}

// Test helper: wipe the in-memory state.
export function __resetMemory() {
  memoryState = null;
}
