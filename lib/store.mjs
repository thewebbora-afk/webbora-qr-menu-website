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
  seq: { order: 0, bill: 0 },
  orders: [], // {id, table, billId, items:[{id,name,price,qty}], total, note, status, tokenHash, createdAt}
  bills: [], // {id, table, orderIds:[], total, status: open|billed|paid, createdAt, billedAt, paidAt}
  loginGuard: {}, // ip -> {fails, lockedUntil}
});

const VERCEL_PATHNAME = "qr-menu-website/state.json";

let memoryState = null;
let backendPromise = null;

function vercelBlobConfigured() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

async function getBackend() {
  if (process.env.QR_STORAGE === "memory") return null;
  if (!backendPromise) {
    backendPromise = (async () => {
      if (vercelBlobConfigured()) {
        const { put, get } = await import("@vercel/blob");
        return { kind: "vercel", put, get };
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
    if (raw && typeof raw === "object") return { ...EMPTY_STATE(), ...raw };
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
  return structuredClone(memoryState);
}

export async function saveState(state) {
  const backend = await getBackend();
  if (backend?.kind === "vercel") {
    await backend.put(VERCEL_PATHNAME, JSON.stringify(state), {
      access: "private",
      allowOverwrite: true,
      addRandomSuffix: false,
      contentType: "application/json",
    });
    return;
  }
  if (backend?.kind === "netlify") {
    await backend.store.setJSON("state", state);
    return;
  }
  memoryState = structuredClone(state);
}

// Test helper: wipe the in-memory state.
export function __resetMemory() {
  memoryState = null;
}
