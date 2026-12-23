// Regression test for the admin new-order sound bug:
// no sound when a takeaway order arrived, then the chime blasted out when
// staff tapped "Prepared" (the tap unlocked a suspended AudioContext and a
// queued resume() finally resolved, scheduling the tones late).
// Runs public/admin.js in a vm with a stubbed DOM + AudioContext.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const src = readFileSync(new URL("../public/admin.js", import.meta.url), "utf8");

// ---- Fake AudioContext: starts suspended, resume() only resolves when the
// test "taps" (simulating browser autoplay policy). ----
let tones = 0;
let resumeResolvers = [];
class FakeAudioContext {
  constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
  resume() {
    if (this.state === "running") return Promise.resolve();
    return new Promise((r) => resumeResolvers.push(r));
  }
  createOscillator() { tones++; return { type: "", frequency: { value: 0 }, connect() { return this; }, start() {}, stop() {} }; }
  createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() { return this; } }; }
  createBuffer() { return {}; }
  createBufferSource() { return { buffer: null, connect() { return this; }, start() {} }; }
}
function simulateTap(ctx) { // user gesture: browser lets audio run
  ctx.state = "running";
  resumeResolvers.forEach((r) => r());
  resumeResolvers = [];
}

// ---- Fake DOM ----
function fakeEl() {
  return {
    textContent: "", innerHTML: "", value: "", disabled: false, dataset: {}, style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, closest: () => null, focus() {},
  };
}
const els = new Map();
const docHandlers = {};
const documentStub = {
  title: "Admin",
  visibilityState: "visible",
  querySelector: (s) => { if (!els.has(s)) els.set(s, fakeEl()); return els.get(s); },
  querySelectorAll: () => [],
  addEventListener: (evt, fn) => { (docHandlers[evt] ||= []).push(fn); },
};

// ---- Fake API: state responses queued by the test ----
let stateQueue = [];
const baseState = (orders) => ({ orders, bills: [], waiterCalls: [], tableCount: 8 });
const takeaway = (id) => ({
  id, type: "takeaway", table: null, status: "placed", total: 299,
  items: [{ name: "Paneer Tikka", qty: 1, price: 299 }],
  contactNumber: "+919876500002", note: "", createdAt: new Date().toISOString(),
});

const sandbox = {
  console, setTimeout, clearTimeout,
  setInterval: () => 1, clearInterval: () => {},
  document: documentStub,
  window: { AudioContext: FakeAudioContext },
  navigator: {},
  location: { search: "" },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  fetch: async () => ({ ok: true, status: 200, json: async () => stateQueue.shift() }),
  alert() {}, confirm: () => true,
  CSS: { escape: (s) => s },
  URLSearchParams,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src + "\n;globalThis.__t = { chime, alertSound, refresh, enterAdmin, unlockAudio, audioReady, getCtx: () => audioCtx };", sandbox);
const t = sandbox.__t;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) Admin opens (returning session, no tap yet): audio locked.
stateQueue = [baseState([])];
await t.enterAdmin();
assert.equal(t.audioReady(), false, "audio starts locked without a tap");
assert.match(els.get("#alert-banner").textContent, /Tap anywhere/, "banner asks for one tap to enable sound");

// 2) Takeaway order arrives while locked: NO tones may be queued behind the
//    pending resume() (that was the Prepared-click blast).
tones = 0;
stateQueue = [baseState([takeaway(64)])];
await t.refresh(); await sleep(450); // chime attempt times out after 300ms, schedules nothing
assert.equal(tones, 0, "no tones scheduled while audio locked");
assert.match(els.get("#alert-banner").textContent, /Tap anywhere/, "staff told to tap to enable sound");

// 3) Staff tap Prepared: audio unlocks, but the old chime must NOT fire now.
t.unlockAudio();
simulateTap(t.getCtx());
await sleep(50);
assert.equal(tones, 0, "no delayed chime on the Prepared tap");

// 4) Next order arrives after unlock: loud chime rings immediately on arrival.
tones = 0;
stateQueue = [baseState([takeaway(64), takeaway(65)])];
await t.refresh();
assert.ok(tones >= 12, `new takeaway order chimes on arrival (tones=${tones})`);
assert.match(els.get("#alert-banner").textContent, /TAKEAWAY #65/, "banner names the takeaway order");

// 5) Table order also chimes on arrival.
tones = 0;
stateQueue = [baseState([takeaway(64), takeaway(65),
  { ...takeaway(66), type: "table", table: 3 }])];
await t.refresh();
assert.ok(tones >= 12, `new table order chimes on arrival (tones=${tones})`);

// 6) No new order -> no sound (status changes like Prepared stay silent).
tones = 0;
stateQueue = [baseState([{ ...takeaway(64), status: "ready" }, takeaway(65),
  { ...takeaway(66), type: "table", table: 3 }])];
await t.refresh();
assert.equal(tones, 0, "Prepared/status change makes no sound");

console.log("admin-sound.test.mjs: all checks passed");
