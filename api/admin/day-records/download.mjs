// Exact route for GET /api/admin/day-records/download — Vercel's
// [...path] catch-alls here only match one segment, so this nested
// path needs its own function file (same shared handler).
export { default } from "../../[...path].mjs";
