// Admin homepage: password gate -> live orders (default); Table QR codes
// button opens the separate /qr-codes page (each QR downloadable as PNG).
// The session token lives in sessionStorage (cleared when the tab closes)
// and every admin API call is verified again on the server.
const $ = (s) => document.querySelector(s);
const inr = (n) => "₹" + n.toLocaleString("en-IN");
let token = localStorage.getItem("adminToken") || "";
let state = null;
let pollTimer = null;
let knownOrderIds = null; // null until first load (old items never chime)
let knownCallIds = null;
let soundOn = localStorage.getItem("adminSound") !== "off";
let audioCtx = null;
let alertRepeatTimer = null;
let refreshInFlight = false;
const BASE_TITLE = document.title;
let titleTimer = null;

function updateSoundBtn() {
  $("#sound-toggle").textContent = soundOn ? "🔊 Sound on" : "🔇 Sound off";
}
function audioReady() {
  return !!audioCtx && audioCtx.state === "running";
}
function unlockAudio() {
  // Must run inside a user gesture (tap/click/key): browsers keep an
  // AudioContext created or resumed outside a gesture "suspended", and a
  // resume() promise queued then only resolves on the NEXT tap -- which is
  // why the new-order chime used to blast out when staff tapped Prepared.
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no audio */ } }
  if (!audioCtx) return;
  if (audioCtx.state !== "running") audioCtx.resume().catch(() => {});
  try { // silent buffer: fully unlocks audio on iOS Safari
    const src = audioCtx.createBufferSource();
    src.buffer = audioCtx.createBuffer(1, 1, 22050);
    src.connect(audioCtx.destination);
    src.start(0);
  } catch { /* ignore */ }
}
function tone(freq, start, dur, gainPeak = 0.9) {
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = "sine"; osc.frequency.value = freq;
  const t = audioCtx.currentTime + start;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(gainPeak, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t); osc.stop(t + dur + 0.05);
}
async function chime(kind, label = "") {
  if (!soundOn) return false;
  if (!audioReady()) {
    // Audio is still locked (no tap yet on this page, or the browser
    // suspended it). Try a quick resume, but NEVER queue tones behind a
    // pending resume(): they would only sound on the next tap (e.g. the
    // Prepared button) instead of when the order arrives.
    if (audioCtx) {
      await Promise.race([
        audioCtx.resume().catch(() => {}),
        new Promise((r) => setTimeout(r, 300)),
      ]);
    }
    if (!audioReady()) {
      showBanner(`🔇 New order${label ? " — " + label : ""}! Tap anywhere once to enable the order sound.`);
      return false;
    }
  }
  if (kind === "waiter") { // bell: three bright rings
    [0, 0.4, 0.8, 1.2, 1.6].forEach((t) => { tone(1568, t, 0.55); tone(2093, t, 0.4, 0.45); tone(1046, t, 0.55, 0.5); });
  } else { // new order: loud two-tone, three rounds so staff hear it
    [0, 0.7, 1.4, 2.1].forEach((t) => { tone(880, t, 0.45); tone(1318, t + 0.2, 0.55); tone(1760, t + 0.2, 0.4, 0.4); });
  }
  return true;
}
function stopAlertRepeat() {
  clearInterval(alertRepeatTimer);
  alertRepeatTimer = null;
}
async function alertSound(kind, label = "") {
  // Ring on arrival, then repeat every 6s (up to 4 more times) until staff
  // tap anywhere to acknowledge -- a single chime is easy to miss in a kitchen.
  stopAlertRepeat();
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  if (!(await chime(kind, label))) return;
  let repeats = 0;
  alertRepeatTimer = setInterval(async () => {
    if (++repeats > 4 || !soundOn || !audioReady()) { stopAlertRepeat(); return; }
    await chime(kind);
  }, 6000);
}
function flashTitle(text) {
  clearInterval(titleTimer);
  let on = false;
  titleTimer = setInterval(() => { document.title = on ? BASE_TITLE : text; on = !on; }, 900);
  setTimeout(() => { clearInterval(titleTimer); document.title = BASE_TITLE; }, 30000);
}
function showBanner(text) {
  const b = $("#alert-banner");
  b.textContent = text;
  b.classList.remove("hidden");
}
for (const evt of ["pointerdown", "touchstart", "keydown", "click"]) {
  document.addEventListener(evt, () => { // any tap unlocks audio + acknowledges alerts
    if (soundOn) unlockAudio();
    stopAlertRepeat();
    clearInterval(titleTimer); document.title = BASE_TITLE;
  }, { passive: true });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (soundOn && audioCtx && audioCtx.state !== "running") audioCtx.resume().catch(() => {});
  if (token) refresh(); // catch orders that arrived while tab was hidden
});

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || "Something went wrong."); err.status = res.status; throw err; }
  return data;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function login(e) {
  e.preventDefault();
  unlockAudio(); // login tap is the user gesture that unlocks sound
  const btn = $("#login-btn");
  btn.disabled = true;
  $("#login-error").textContent = "";
  try {
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: $("#password").value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Login failed.");
    token = data.token;
    localStorage.setItem("adminToken", token);
    $("#password").value = "";
    const next=new URLSearchParams(location.search).get("next"); if(next==="/qr-codes"){location.replace(next);return;} await enterAdmin();
  } catch (err) {
    $("#login-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function logout() {
  token = "";
  localStorage.removeItem("adminToken");
  clearInterval(pollTimer);
  $("#admin").classList.add("hidden");
  $("#gate").classList.remove("hidden");
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  ["orders", "bills", "menu", "photos", "days"].forEach((t) => $("#tab-" + t).classList.toggle("hidden", t !== name));
  if (name === "photos") loadPhotos();
  if (name === "menu") loadMenuEditor();
  if (name === "days") loadDayRecords();
}

async function enterAdmin() {
  state = await api("/api/admin/state"); // throws if token invalid/expired
  knownOrderIds = new Set(state.orders.map((o) => o.id));
  knownCallIds = new Set((state.waiterCalls || []).map((c) => c.id));
  updateSoundBtn();
  $("#gate").classList.add("hidden");
  $("#admin").classList.remove("hidden");
  showTab("orders"); // default page after login: Live orders
  render();
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 1000);
  if (soundOn && !audioReady()) {
    // Returning session (no login tap): browsers block sound until a tap.
    showBanner("🔊 Tap anywhere once to enable the new-order sound.");
  }
  // An order that arrived seconds ago (e.g. while this page was loading)
  // still rings instead of being silently treated as "old".
  const fresh = state.orders.filter((o) => o.status === "placed" && Date.now() - new Date(o.createdAt).getTime() < 60000);
  if (fresh.length) {
    const tables = fresh.map((o) => (o.type === "takeaway" ? `🥡 TAKEAWAY #${o.id}` : `Table ${o.table}`)).join(", ");
    showBanner(`🧾 New order — ${tables}`);
    flashTitle(`🧾 New order — ${tables}`);
    alertSound("order", tables);
  }
}

async function refresh() {
  if (refreshInFlight) return; // polls must not overlap / double-detect
  refreshInFlight = true;
  try {
    state = await api("/api/admin/state");
    const newOrders = state.orders.filter((o) => knownOrderIds && !knownOrderIds.has(o.id));
    const newCalls = (state.waiterCalls || []).filter((c) => knownCallIds && !knownCallIds.has(c.id));
    knownOrderIds = new Set(state.orders.map((o) => o.id));
    knownCallIds = new Set((state.waiterCalls || []).map((c) => c.id));
    if (newCalls.length) {
      const tables = newCalls.map((c) => `Table ${c.table}`).join(", ");
      showBanner(`🔔 Waiter called — ${tables}`);
      alertSound("waiter", tables);
      flashTitle(`🔔 Waiter called — ${tables}`);
      showWaiterPopup(newCalls);
    }
    if (newOrders.length) {
      const tables = newOrders.map((o) => (o.type === "takeaway" ? `🥡 TAKEAWAY #${o.id}` : `Table ${o.table}`)).join(", ");
      showBanner(`🧾 New order — ${tables}`);
      alertSound("order", tables);
      flashTitle(`🧾 New order — ${tables}`);
    }
    render();
  } catch (err) {
    if (err.status === 401) logout(); // transient network errors: keep polling
  } finally {
    refreshInFlight = false;
  }
}

function render() {
  if (!state) return;
  const openBills = state.bills.filter((b) => b.status !== "paid");
  const liveOrders = state.orders.filter((o) => o.status !== "served");
  renderWaiterCalls();
  $("#stats").innerHTML = `
    <div class="stat"><b>${(state.waiterCalls || []).length}</b>Waiter calls</div>
    <div class="stat"><b>${liveOrders.length}</b>Live orders</div>
    <div class="stat"><b>${openBills.filter((b) => b.type !== "takeaway").length} / ${state.tableCount}</b>Tables busy</div>
    <div class="stat"><b>${inr(openBills.reduce((s, b) => s + b.total, 0))}</b>Open bill total</div>`;
  renderOrders();
  renderBills();
}

function renderWaiterCalls() {
  const calls = state.waiterCalls || [];
  $("#waiter-calls").innerHTML = calls.length
    ? `<div class="waiter-box"><h2>🔔 Waiter called</h2>${calls.map((c) => `
        <div class="row waiter-row">
          <div><strong>Table ${c.table}</strong>
            <div class="muted">${new Date(c.createdAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</div>
          </div>
          <button class="btn gold" data-waiter-done="${c.id}">Done ✓</button>
        </div>`).join("")}</div>`
    : "";
  if (!calls.length) $("#alert-banner").classList.add("hidden");
}


// 📍 Location badge on table orders (takeaway never has one).
function formatDistance(m) {
  if (!Number.isFinite(m)) return "";
  return m < 950 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
}
function locationBadge(lc) {
  if (lc.status === "at-cafe") return `📍 <strong>At the café</strong> <span class="muted">(${formatDistance(lc.distanceMeters)} away)</span>`;
  if (lc.status === "far") return `⚠️ 📍 <strong>Placed about ${formatDistance(lc.distanceMeters)} away</strong> <span class="muted">— check this table before preparing</span>`;
  if (lc.status === "not-shared") return `📍 <span class="muted">Location not shared — please confirm at the table</span>`;
  if (lc.status === "not-setup") return `📍 <span class="muted">Location check not set up yet (Menu tab)</span>`;
  return "";
}

function orderCard(o) {
  const isTakeaway = o.type === "takeaway";
  // Takeaway: Start preparing -> Prepared ✓ (customer gets a popup)
  // -> Mark handed over. Table flow unchanged.
  const actions = [];
  if (o.status === "placed") actions.push({ next: "preparing", label: "Start preparing" });
  if (isTakeaway && (o.status === "placed" || o.status === "preparing")) {
    actions.push({ next: "ready", label: "Prepared ✓", gold: true });
  }
  if (o.status === "ready") actions.push({ next: "served", label: "Mark handed over" });
  if (!isTakeaway && o.status === "preparing") actions.push({ next: "served", label: "Mark served" });
  return `<div class="card">
    <div class="row">
      <div><strong>${isTakeaway ? "🥡 TAKEAWAY" : `Table ${o.table}`}</strong> · Order #${o.id}
        ${isTakeaway ? `<span class="pill billed">TAKEAWAY</span>` : ""}
        <span class="pill${o.status === "ready" ? " paid" : ""}">${o.status === "ready" ? "prepared ✓ ready" : esc(o.status)}</span>
        <div class="muted">${new Date(o.createdAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</div>
      </div>
      <div class="total">${inr(o.total)}</div>
    </div>
    <ul class="items">${o.items.map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.price * i.qty)}</li>`).join("")}</ul>
    ${!isTakeaway && o.locationCheck ? `<p>${locationBadge(o.locationCheck)}</p>` : ""}
    ${isTakeaway && o.contactNumber ? `<p>📞 <a href="tel:${esc(o.contactNumber)}"><strong>${esc(o.contactNumber)}</strong></a> <span class="muted">— call to confirm this order</span></p>` : ""}
    ${o.note ? `<p class="muted">Note: ${esc(o.note)}</p>` : ""}
    ${actions.length ? `<div class="actions">${actions.map((a) => `<button class="btn ${a.gold ? "gold " : ""}small" data-order-status="${o.id}" data-next="${a.next}">${a.label}</button>`).join("")}</div>` : ""}
  </div>`;
}

function renderOrders() {
  const orders = [...state.orders].sort((a, b) => b.id - a.id);
  $("#orders").innerHTML = orders.length
    ? orders.map(orderCard).join("")
    : `<div class="card muted">No orders yet. Scan a table QR and place a test order.</div>`;
}

function renderBills() {
  const bills = [...state.bills].sort((a, b) => b.id - a.id);
  $("#bills").innerHTML = bills.length
    ? bills
        .map((b) => {
          const orders = state.orders.filter((o) => b.orderIds.includes(o.id));
          const lines = orders.flatMap((o) => o.items);
          const isTakeaway = b.type === "takeaway";
          return `<div class="card">
            <div class="row">
              <div><strong>${isTakeaway ? "🥡 TAKEAWAY" : `Table ${b.table}`}</strong> · Bill #${b.id}${isTakeaway && orders[0] ? ` · Order #${orders[0].id}` : ""}
                <span class="pill ${b.status}">${b.status === "open" ? "running" : b.status}</span>
                <div class="muted">${isTakeaway ? "Takeaway bill — customer already has the GST bill" : `${orders.length} order${orders.length === 1 ? "" : "s"} combined`}${isTakeaway && (b.contactNumber || orders[0]?.contactNumber) ? ` · 📞 <a href="tel:${esc(b.contactNumber || orders[0].contactNumber)}">${esc(b.contactNumber || orders[0].contactNumber)}</a>` : ""}</div>
              </div>
              <div class="total">${inr(b.total)}</div>
            </div>
            <ul class="items">${lines.map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.price * i.qty)}</li>`).join("")}</ul>
            ${orders.reduce((sum, o) => sum + (o.gstAmount || 0), 0) > 0 ? `<div class="muted">Including GST ${inr(orders.reduce((sum, o) => sum + (o.gstAmount || 0), 0))}</div>` : ""}
            <div class="actions">
              ${b.status === "open" ? `<button class="btn small" data-bill-generate="${b.id}">Generate bill</button>` : ""}
              ${b.status !== "paid" ? `<button class="btn gold small" data-bill-pay="${b.id}">Mark paid</button>` : `<span class="muted">Paid ${b.paidAt ? new Date(b.paidAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : ""}${isTakeaway ? "." : " — table is free for a fresh bill."}</span>`}
            </div>
          </div>`;
        })
        .join("")
    : `<div class="card muted">No bills yet.</div>`;
}

document.addEventListener("click", async (e) => {
  const tab = e.target.closest("[data-tab]");
  if (tab) {
    showTab(tab.dataset.tab);
    return;
  }
  try {
    const statusBtn = e.target.closest("[data-order-status]");
    if (statusBtn) {
      await api("/api/admin/order-status", { method: "POST", body: JSON.stringify({ orderId: Number(statusBtn.dataset.orderStatus), status: statusBtn.dataset.next }) });
      await refresh();
    }
    const genBtn = e.target.closest("[data-bill-generate]");
    if (genBtn) {
      await api("/api/admin/bill-generate", { method: "POST", body: JSON.stringify({ billId: Number(genBtn.dataset.billGenerate) }) });
      await refresh();
    }
    const removeBtn = e.target.closest("[data-photo-remove]");
    if (removeBtn) {
      removeBtn.disabled = true;
      await api("/api/admin/photo-remove", { method: "POST", body: JSON.stringify({ itemId: removeBtn.dataset.photoRemove }) });
      await loadPhotos();
    }
    const waiterBtn = e.target.closest("[data-waiter-done]");
    if (waiterBtn) {
      waiterBtn.disabled = true;
      await api("/api/admin/waiter-done", { method: "POST", body: JSON.stringify({ callId: Number(waiterBtn.dataset.waiterDone) }) });
      await refresh();
    }
    const savePriceBtn = e.target.closest("[data-menu-save]");
    if (savePriceBtn) {
      const itemId = savePriceBtn.dataset.menuSave;
      const input = document.querySelector(`[data-menu-price="${CSS.escape(itemId)}"]`);
      savePriceBtn.disabled = true;
      await api("/api/admin/menu-item", { method: "POST", body: JSON.stringify({ itemId, price: Number(input.value) }) });
      await loadMenuEditor();
    }
    const availBtn = e.target.closest("[data-menu-avail]");
    if (availBtn) {
      availBtn.disabled = true;
      await api("/api/admin/menu-item", { method: "POST", body: JSON.stringify({ itemId: availBtn.dataset.menuAvail, available: availBtn.dataset.next === "yes" }) });
      await loadMenuEditor();
    }
    const delBtn = e.target.closest("[data-menu-delete]");
    if (delBtn && confirm(`Delete "${delBtn.dataset.name}" from the menu?`)) {
      delBtn.disabled = true;
      await api("/api/admin/menu-delete", { method: "POST", body: JSON.stringify({ itemId: delBtn.dataset.menuDelete }) });
      await loadMenuEditor();
    }
    const restoreBtn = e.target.closest("[data-menu-restore]");
    if (restoreBtn) {
      restoreBtn.disabled = true;
      await api("/api/admin/menu-restore", { method: "POST", body: JSON.stringify({ itemId: restoreBtn.dataset.menuRestore }) });
      await loadMenuEditor();
    }
    const payBtn = e.target.closest("[data-bill-pay]");
    if (payBtn) {
      await api("/api/admin/bill-pay", { method: "POST", body: JSON.stringify({ billId: Number(payBtn.dataset.billPay) }) });
      await refresh();
    }
  } catch (err) {
    alert(err.message);
  }
});

$("#login-form").addEventListener("submit", login);
$("#sound-toggle").addEventListener("click", () => {
  soundOn = !soundOn;
  localStorage.setItem("adminSound", soundOn ? "on" : "off");
  updateSoundBtn();
  if (soundOn) { unlockAudio(); chime("order"); } // test sound so staff know it works
});
$("#sound-test").addEventListener("click", () => {
  if (!soundOn) { soundOn = true; localStorage.setItem("adminSound", "on"); updateSoundBtn(); }
  unlockAudio();
  chime("order");
  setTimeout(() => chime("waiter"), 2300);
  showBanner("🔔 Test sound — order chime, then waiter bell. If you heard both, sound is ready.");
});
$("#logout").addEventListener("click", logout);

// Returning staff with a still-valid session skip the gate.
if (token) enterAdmin().catch(logout);

// ---- Menu photos: tap Change photo -> phone gallery/camera -> done ----
async function loadPhotos() {
  const grid = $("#photo-grid");
  try {
    const data = await fetch("/api/menu").then((r) => r.json());
    grid.innerHTML = data.menu.map((item) => `
      <div class="card photo-card">
        ${item.photo_url ? `<img src="${esc(item.photo_url)}" alt="${esc(item.name)}" loading="lazy">` : `<div class="photo-thumb-empty">🍽️</div>`}
        <h3>${esc(item.name)}</h3>
        <div class="muted">${esc(item.category || "")} · ${inr(item.price)}${item.photoUploaded ? " · your photo" : ""}</div>
        <label class="btn gold big" style="text-align:center;cursor:pointer">
          📷 Change photo
          <input type="file" accept="image/*" hidden data-photo-input="${esc(item.id)}">
        </label>
        ${item.photoUploaded ? `<button class="btn ghost" data-photo-remove="${esc(item.id)}">Remove my photo</button>` : ""}
        <div class="photo-status" id="photo-status-${esc(item.id)}"></div>
      </div>`).join("");
  } catch {
    grid.innerHTML = `<div class="card muted">Menu could not load. Please refresh.</div>`;
  }
}

// Shrink the phone photo to max 800px JPEG so upload is fast on mobile data.
function resizeToJpeg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("resize failed"))), "image/jpeg", 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That photo could not be opened.")); };
    img.src = url;
  });
}

document.addEventListener("change", async (e) => {
  const input = e.target.closest("[data-photo-input]");
  if (!input || !input.files?.[0]) return;
  const itemId = input.dataset.photoInput;
  const status = document.getElementById(`photo-status-${itemId}`);
  const label = input.closest("label");
  try {
    status.className = "photo-status";
    status.textContent = "Uploading photo…";
    label.style.opacity = ".55";
    label.style.pointerEvents = "none";
    const blob = await resizeToJpeg(input.files[0]);
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    await api("/api/admin/photo", { method: "POST", body: JSON.stringify({ itemId, image: base64 }) });
    await loadPhotos();
    const done = document.getElementById(`photo-status-${itemId}`);
    if (done) done.textContent = "✓ Done — customers can see this photo now.";
  } catch (err) {
    status.className = "photo-status err";
    status.textContent = err.message || "Upload failed. Please try again.";
    label.style.opacity = "";
    label.style.pointerEvents = "";
  } finally {
    input.value = "";
  }
});

// ---- Menu editor: price / sold-out / delete / add, no sheet needed ----
async function loadMenuEditor() {
  const box = $("#menu-editor");
  try {
    const data = await api("/api/admin/menu");
    $("#gst-input").value = data.gstPercent ?? 0;
    if (data.locationCheck) {
      $("#loc-mode").value = data.locationCheck.mode || "off";
      $("#loc-radius").value = String(data.locationCheck.radiusMeters || 300);
      capturedCafeLocation = data.locationCheck.hasLocation
        ? { lat: data.locationCheck.lat, lng: data.locationCheck.lng } : null;
      $("#loc-status").textContent = data.locationCheck.enabled
        ? `✓ Location check is ON (${data.locationCheck.mode === "block" ? "far table orders blocked" : "far table orders warn you"}, within ${formatDistance(data.locationCheck.radiusMeters)}). Takeaway is never checked.`
        : data.locationCheck.hasLocation
          ? "Cafe location saved, but location check is OFF. Choose Warn or Block and Save to turn it on."
          : "Not set up yet — stand inside the cafe and tap “Use my current location”.";
    }
    const cats = [...new Set(data.menu.map((m) => m.category || "Menu"))];
    $("#category-list").innerHTML = cats.map((c) => `<option value="${esc(c)}">`).join("");
    box.innerHTML = data.menu.map((item) => `
      <div class="card menu-row${item.hidden ? " is-hidden-item" : ""}">
        <div class="row">
          <div>
            <strong>${esc(item.name)}</strong>
            ${typeof item.veg === "boolean" ? `<span class="veg ${item.veg ? "yes" : "no"}">${item.veg ? "● VEG" : "● NON-VEG"}</span>` : ""}
            <div class="muted">${esc(item.category || "Menu")}${item.hidden ? " · deleted (not on customer menu)" : item.available === false ? " · sold out" : ""}</div>
          </div>
          <span class="price-edit">₹<input type="number" min="1" max="100000" step="1" value="${item.price}" data-menu-price="${esc(item.id)}" aria-label="Price of ${esc(item.name)}">
          <button class="btn small" data-menu-save="${esc(item.id)}">Save price</button></span>
        </div>
        <div class="actions" style="margin-top:10px">
          ${item.hidden
            ? `<button class="btn gold small" data-menu-restore="${esc(item.id)}">Bring back</button>`
            : `<button class="btn ghost small" data-menu-avail="${esc(item.id)}" data-next="${item.available === false ? "yes" : "no"}">${item.available === false ? "Mark available" : "Mark sold out"}</button>
               <button class="btn ghost small danger" data-menu-delete="${esc(item.id)}" data-name="${esc(item.name)}">Delete item</button>`}
        </div>
      </div>`).join("") || `<div class="card muted">Menu is empty. Add your first item above.</div>`;
  } catch (err) {
    box.innerHTML = `<div class="card muted">Menu could not load. ${esc(err.message)}</div>`;
  }
}


// ---- Location check settings (table orders only) ----
let capturedCafeLocation = null;
$("#loc-capture").addEventListener("click", () => {
  const status = $("#loc-status");
  if (!navigator.geolocation) { status.textContent = "This phone/browser does not share location. Please open admin on your phone inside the cafe."; return; }
  status.textContent = "📍 Getting this phone's location… please allow location if asked.";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      capturedCafeLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      status.textContent = `✓ Cafe location captured (accuracy about ${Math.round(pos.coords.accuracy)} m). Now choose Warn or Block and tap Save.`;
      if ($("#loc-mode").value === "off") $("#loc-mode").value = "warn";
    },
    () => { status.textContent = "Location was not shared. Please allow location for this site in your phone settings, then tap again."; },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
});
$("#loc-save").addEventListener("click", async () => {
  const btn = $("#loc-save");
  const status = $("#loc-status");
  btn.disabled = true;
  try {
    const data = await api("/api/admin/settings", {
      method: "POST",
      body: JSON.stringify({ locationCheck: {
        mode: $("#loc-mode").value,
        radiusMeters: Number($("#loc-radius").value),
        ...(capturedCafeLocation ? { lat: capturedCafeLocation.lat, lng: capturedCafeLocation.lng } : {}),
      } }),
    });
    status.textContent = data.locationCheck.enabled
      ? `✓ Saved — location check ON for table orders (${data.locationCheck.mode === "block" ? "far orders blocked" : "far orders warn you"}). Takeaway orders are never checked.`
      : "✓ Saved — location check is OFF.";
  } catch (err) {
    status.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$("#add-item-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#add-btn");
  btn.disabled = true;
  $("#add-error").textContent = "";
  try {
    const vegVal = $("#add-veg").value;
    const data = await api("/api/admin/menu-add", {
      method: "POST",
      body: JSON.stringify({
        name: $("#add-name").value,
        price: Number($("#add-price").value),
        category: $("#add-category").value,
        description: $("#add-desc").value,
        veg: vegVal === "veg" ? true : vegVal === "nonveg" ? false : null,
      }),
    });
    e.target.reset();
    await loadMenuEditor();
    alert(`✓ "${data.item.name}" added to the menu. Add its photo from the Menu photos tab.`);
  } catch (err) {
    $("#add-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

// ---- Waiter demand popup ----
let popupCallIds = [];
function showWaiterPopup(calls) {
  popupCallIds = calls.map((c) => c.id);
  const tables = calls.map((c) => `Table No. ${c.table}`).join(", ");
  $("#waiter-modal-title").textContent = `Waiter demand on ${tables}`;
  $("#waiter-modal-text").textContent = calls.length > 1
    ? "Customers are waiting for a waiter at these tables."
    : "A customer is waiting for a waiter at this table.";
  $("#waiter-modal").classList.remove("hidden");
}
function hideWaiterPopup() { $("#waiter-modal").classList.add("hidden"); popupCallIds = []; }
$("#waiter-modal-close").addEventListener("click", hideWaiterPopup);
$("#waiter-modal-done").addEventListener("click", async () => {
  const btn = $("#waiter-modal-done");
  btn.disabled = true;
  try {
    for (const id of popupCallIds) {
      await api("/api/admin/waiter-done", { method: "POST", body: JSON.stringify({ callId: id }) });
    }
    hideWaiterPopup();
    await refresh();
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---- Day records: close day, view past summaries ----
// Reports auto-delete 7 days after the day is closed; download
// buttons (per day + all, DOCX primary / CSV) save a copy before deletion.
async function downloadReport(path, filename) {
  const res = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Download failed.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function loadDayRecords() {
  const box = $("#day-records");
  try {
    const data = await api("/api/admin/day-records");
    box.innerHTML = data.records.length ? data.records.map((r) => `
      <details class="card">
        <summary style="cursor:pointer"><strong>${esc(r.date)}</strong> · ${r.totalOrders} orders · ${inr(r.totalSales)} sales${r.gstCollected ? ` · GST ${inr(r.gstCollected)}` : ""}</summary>
        <p class="muted">Closed ${new Date(r.closedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}${r.expiresAt ? ` · ⏳ auto-deletes ${new Date(r.expiresAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}` : ""}</p>
        <p style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn gold small" type="button" data-download-report="${r.id}" data-format="docx" data-date="${esc(r.date)}">⬇ Download DOCX</button>
          <button class="btn ghost small" type="button" data-download-report="${r.id}" data-format="csv" data-date="${esc(r.date)}">⬇ Download CSV</button>
        </p>
        <h4 style="color:var(--green);margin:10px 0 4px">Per-table totals</h4>
        <ul class="items">${Object.entries(r.perTable).sort((a,b)=>String(a[0]).localeCompare(String(b[0]), undefined, {numeric:true})).map(([t, amt]) => `<li>${t === "TAKEAWAY" ? "🥡 TAKEAWAY" : `Table ${esc(t)}`} — ${inr(amt)}</li>`).join("") || "<li>No orders</li>"}</ul>
        <h4 style="color:var(--green);margin:10px 0 4px">Items sold</h4>
        <ul class="items">${r.itemsSold.map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.amount)}</li>`).join("") || "<li>Nothing sold</li>"}</ul>
        ${(r.takeawayContacts || []).length ? `<h4 style="color:var(--green);margin:10px 0 4px">Takeaway contacts</h4>
        <ul class="items">${r.takeawayContacts.map((c) => `<li>🥡 Order #${c.orderId} — 📞 <a href="tel:${esc(c.contactNumber)}">${esc(c.contactNumber)}</a> — ${inr(c.total)}</li>`).join("")}</ul>` : ""}
      </details>`).join("")
      : `<div class="card muted">No closed days yet. Your first day summary will appear here after you close the day.</div>`;
  } catch (err) {
    box.innerHTML = `<div class="card muted">Day records could not load. ${esc(err.message)}</div>`;
  }
}
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-download-report]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await downloadReport(
      `/api/admin/day-records/download?id=${encodeURIComponent(btn.dataset.downloadReport)}&format=${btn.dataset.format}`,
      `daily-report-${btn.dataset.date}.${btn.dataset.format}`);
  } catch (err) { alert(err.message); } finally { btn.disabled = false; }
});
for (const format of ["docx", "csv"]) {
  $(`#download-all-${format}`).addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await downloadReport(`/api/admin/day-records/download?all=1&format=${format}`, `daily-reports-all.${format}`);
    } catch (err) { alert(err.message); } finally { btn.disabled = false; }
  });
}
$("#close-day").addEventListener("click", async () => {
  if (!confirm("Close the day?\n\nToday's summary will be saved, and all orders, bills and waiter calls will be cleared for a fresh start.")) return;
  const btn = $("#close-day");
  btn.disabled = true;
  try {
    const data = await api("/api/admin/close-day", { method: "POST", body: "{}" });
    knownOrderIds = new Set(); knownCallIds = new Set();
    hideWaiterPopup();
    await refresh();
    await loadDayRecords();
    alert(`✓ Day closed. ${data.record.date}: ${data.record.totalOrders} orders, ${inr(data.record.totalSales)} sales. New day started fresh.`);
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.addEventListener("click", (e) => {
  const preset = e.target.closest("[data-gst-preset]");
  if (preset) $("#gst-input").value = preset.dataset.gstPreset;
});
$("#gst-save").addEventListener("click", async () => {
  const btn = $("#gst-save");
  btn.disabled = true;
  try {
    const data = await api("/api/admin/settings", { method: "POST", body: JSON.stringify({ gstPercent: Number($("#gst-input").value) }) });
    $("#gst-status").textContent = `✓ GST set to ${data.gstPercent}% — new orders will include it.`;
  } catch (err) {
    $("#gst-status").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
