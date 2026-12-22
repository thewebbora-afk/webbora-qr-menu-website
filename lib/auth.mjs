import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Admin password comes ONLY from the ADMIN_PASSWORD environment variable
// (set in Vercel/Netlify environment variables).
// It is never stored in code or in the database.

const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

function sha256(value) {
  return createHash("sha256").update(String(value)).digest();
}

function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.ADMIN_PASSWORD) return sha256(`session:${process.env.ADMIN_PASSWORD}`).toString("hex");
  return null;
}

export function adminConfigured() {
  return Boolean(process.env.ADMIN_PASSWORD);
}

// Constant-time password check: compare SHA-256 digests so neither the
// length nor the content of the real password leaks through timing.
export function checkPassword(candidate) {
  if (!process.env.ADMIN_PASSWORD || typeof candidate !== "string" || !candidate || candidate.length > 256) return false;
  return timingSafeEqual(sha256(candidate), sha256(process.env.ADMIN_PASSWORD));
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

// Signed, expiring session token: base64url(payload).base64url(hmac)
export function issueSession() {
  const secret = sessionSecret();
  if (!secret) return null;
  const payload = b64url(JSON.stringify({ role: "admin", exp: Date.now() + SESSION_TTL_MS, jti: randomBytes(8).toString("hex") }));
  const sig = b64url(createHmac("sha256", secret).update(payload).digest());
  return `${payload}.${sig}`;
}

export function verifySession(token) {
  const secret = sessionSecret();
  if (!secret || typeof token !== "string") return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = createHmac("sha256", secret).update(payload).digest();
  let given;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return false;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.role === "admin" && typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

export function newCustomerToken() {
  return randomBytes(24).toString("base64url");
}

export function hashToken(token) {
  return sha256(token).toString("hex");
}

export function tokenMatches(token, storedHash) {
  if (typeof token !== "string" || !token || !storedHash) return false;
  const a = Buffer.from(hashToken(token));
  const b = Buffer.from(storedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}
