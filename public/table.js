// Customer page — opened directly from a QR code, no password.
// Table QR (/table/N, also ?table=N): running table bill, order more,
// call waiter. Takeaway QR (/takeaway, counter or from home): same menu,
// but NO call waiter and NO order-more — after placing the order the
// customer directly sees their order number + GST bill, and this page
// polls their own order so a popup appears the moment admin taps
// "Prepared ✓" ("Your order is ready!").
// No admin links, no other-table navigation.
const $ = (s) => document.querySelector(s);
const inr = (n) => "₹" + n.toLocaleString("en-IN");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const pathMatch = location.pathname.match(/\/table\/(\d+)/);
const table = Number(pathMatch?.[1] || new URLSearchParams(location.search).get("table"));
const takeaway = /^\/takeaway\/?$/.test(location.pathname) || /(?:^|[?&])takeaway=1(?:&|$)/.test(location.search || "");
let menu = [];
let category = "All";
let query = "";
let vegFilter = "all";
let gstPercent = 0;
let locationCheckEnabled = false; // table orders only, never takeaway
const cart = new Map(); // dishId -> qty

function show(view) {
  ["menu-view", "checkout-view", "confirm-view"].forEach((id) =>
    $("#" + id).classList.toggle("hidden", id !== view)
  );
  $("#cartbar").classList.toggle("hidden", view !== "menu-view" || cartCount() === 0);
  window.scrollTo(0, 0);
}

function cartCount() {
  return [...cart.values()].reduce((s, q) => s + q, 0);
}
function cartSubtotal() {
  return [...cart.entries()].reduce((s, [id, q]) => s + (menu.find((m) => m.id === id)?.price || 0) * q, 0);
}
function cartGst() { return Math.round((cartSubtotal() * gstPercent) / 100); }
function cartTotal() { return cartSubtotal() + cartGst(); }

// Categories come from the Google Sheet "category" column. Group items
// under clear section headings, in the sheet's order of first appearance
// (Starters, Mains, Biryani & Rice, South Indian, Breads, Beverages,
// Desserts for the sample menu). Items without a category fall under "Menu".
function categoryOf(d) {
  return String(d.category || "").trim() || "Menu";
}
function groupByCategory(dishes) {
  const groups = new Map();
  for (const d of dishes) {
    const cat = categoryOf(d);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(d);
  }
  return [...groups.entries()].map(([name, items]) => ({ name, items }));
}

function renderChips() {
  const cats = ["All", ...new Set(menu.map(categoryOf))];
  $("#chips").innerHTML = cats
    .map((c) => `<button data-cat="${esc(c)}" class="${c === category ? "active" : ""}">${esc(c)}</button>`)
    .join("");
}

function dishCard(d) {
      const qty = cart.get(d.id) || 0;
      const soldOut = d.available === false;
      const photo = d.photo_url
        ? `<img class="dish-photo" src="${esc(d.photo_url)}" alt="${esc(d.name)}" loading="lazy" data-photo-fallback>`
        : `<div class="dish-photo placeholder" aria-hidden="true">🍽</div>`;
      return `<div class="card dish${soldOut ? " sold-out" : ""}">
        ${photo}
        <div class="dish-cat">${esc(categoryOf(d))}</div>
        <div class="row"><h3>${esc(d.name)}</h3>${typeof d.veg === "boolean" ? `<span class="veg ${d.veg ? "yes" : "no"}">${d.veg ? "● VEG" : "● NON-VEG"}</span>` : ""}</div>
        <div class="desc">${esc(d.description ?? d.desc ?? "")}</div>
        <div class="foot">
          <span class="price">${inr(d.price)}</span>
          ${soldOut
            ? `<span class="pill">Sold out</span>`
            : qty === 0
              ? `<button class="btn small" data-add="${esc(d.id)}">Add</button>`
              : `<span class="qty"><button data-dec="${esc(d.id)}" aria-label="Remove one">−</button><strong>${qty}</strong><button data-add="${esc(d.id)}" aria-label="Add one">+</button></span>`}
        </div>
      </div>`;
}

function matchesSearch(d) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [d.name, d.description ?? d.desc ?? "", categoryOf(d)].join(" ").toLowerCase();
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

function renderMenu() {
  const dishes = menu.filter(
    (m) => (category === "All" || categoryOf(m) === category) && matchesSearch(m) && (vegFilter === "all" || (vegFilter === "veg" ? m.veg === true : m.veg === false))
  );
  if (dishes.length === 0) {
    $("#menu").innerHTML = `<div class="no-results">
        <div class="no-results-icon" aria-hidden="true">🍽</div>
        <h2>No items found</h2>
        <p>Nothing matches “${esc(query.trim())}”${category !== "All" ? ` in ${esc(category)}` : ""}. Try another dish, or clear the search to see the full menu.</p>
        <button class="btn" data-clear-search>Clear search</button>
      </div>`;
  } else {
  $("#menu").innerHTML = groupByCategory(dishes)
    .map(({ name, items }) => `<section class="menu-section" aria-label="${esc(name)}">
        <div class="category-heading"><h2>${esc(name)}</h2><span>${items.length} item${items.length === 1 ? "" : "s"}</span></div>
        <div class="menu-grid">${items.map(dishCard).join("")}</div>
      </section>`)
    .join("");
  }
  const count = cartCount();
  $("#cart-summary").textContent = count ? `${count} item${count === 1 ? "" : "s"} · ${inr(cartTotal())}` : "";
  $("#cartbar").classList.toggle("hidden", count === 0 || $("#menu-view").classList.contains("hidden"));
}

function renderCheckout() {
  $("#checkout-items").innerHTML = [...cart.entries()]
    .map(([id, q]) => {
      const d = menu.find((m) => m.id === id);
      return `<li>${q} × ${esc(d.name)} — ${inr(d.price * q)}</li>`;
    })
    .join("");
  $("#checkout-breakdown").innerHTML = gstPercent > 0
    ? `<div class="row muted"><span>Subtotal</span><span>${inr(cartSubtotal())}</span></div>
       <div class="row muted"><span>GST (${gstPercent}%)</span><span>${inr(cartGst())}</span></div>`
    : "";
  $("#checkout-total").textContent = inr(cartTotal());
}

// Same Indian-mobile rule as the server: 10 digits starting 6-9,
// with optional +91 / 91 / 0 prefix. Returns +91XXXXXXXXXX or null.
function normalizeIndianMobile(v) {
  let digits = String(v || "").replace(/[\s\-()]/g, "");
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (/^91\d{10}$/.test(digits)) digits = digits.slice(2);
  else if (/^0\d{10}$/.test(digits)) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

// Table orders only: ask the phone for its location once, at order
// time, so admin can see "at the cafe" vs "placed X km away" (fake
// orders from a photographed QR). GPS off/denied/slow never blocks
// the order — it just goes through as "location not shared".
// Takeaway never asks for location.
function getTableLocation() {
  return new Promise((resolve) => {
    if (takeaway || !locationCheckEnabled || !navigator.geolocation) return resolve(null);
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    setTimeout(() => finish(null), 6000); // never keep a hungry customer waiting
    navigator.geolocation.getCurrentPosition(
      (pos) => finish({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      () => finish(null),
      { enableHighAccuracy: true, timeout: 5500, maximumAge: 60000 }
    );
  });
}

async function placeOrder() {
  const btn = $("#place-order");
  $("#checkout-error").textContent = "";
  // Takeaway authentication: no valid contact number, no order.
  let contactNumber = null;
  if (takeaway) {
    contactNumber = normalizeIndianMobile($("#contact-number").value);
    if (!contactNumber) {
      $("#checkout-error").textContent = "Please enter a valid 10-digit mobile number — we will call it to confirm your takeaway order.";
      $("#contact-number").focus();
      return;
    }
  }
  btn.disabled = true;
  const btnLabel = btn.textContent;
  try {
    if (!takeaway && locationCheckEnabled) btn.textContent = "📍 Checking location…";
    const location = await getTableLocation();
    btn.textContent = "Placing order…";
    // One id per checkout: double-tap / retry after a lost response
    // replays the same id, and the server returns the same order
    // instead of creating a duplicate. A changed cart = a new order.
    const items = [...cart.entries()].map(([id, qty]) => ({ id, qty }));
    const sig = JSON.stringify({ takeaway, table, contactNumber, items, note: $("#note").value });
    let pending = null;
    try { pending = JSON.parse(sessionStorage.getItem("pendingOrder") || "null"); } catch { /* ignore */ }
    if (!pending || pending.sig !== sig) {
      const id = (crypto.randomUUID ? crypto.randomUUID()
        : "ord-" + Date.now() + "-" + Math.random().toString(36).slice(2, 12));
      pending = { id, sig };
      try { sessionStorage.setItem("pendingOrder", JSON.stringify(pending)); } catch { /* private mode */ }
    }
    const res = await fetch("/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(takeaway ? { takeaway: true, contactNumber } : { table, ...(location ? { location } : {}) }),
        items,
        note: $("#note").value,
        clientOrderId: pending.id,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not place the order.");
    try { sessionStorage.removeItem("pendingOrder"); } catch { /* ignore */ }
    // Keep the private token so this device can re-check its own order.
    sessionStorage.setItem(`order-${data.order.id}`, data.token);
    if (takeaway) {
      // Remember the takeaway order on this device (survives reload)
      // and watch it: popup when admin marks it Prepared.
      try { localStorage.setItem("takeawayOrder", JSON.stringify({ id: data.order.id, token: data.token })); } catch { /* private mode */ }
      watchTakeawayOrder(data.order.id, data.token);
    }
    const o = data.order;
    $("#confirm-items").innerHTML = o.items
      .map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.price * i.qty)}</li>`)
      .join("");
    if (takeaway) {
      // Takeaway: order number + full GST bill straight away, no order-more.
      $("#confirm-title").textContent = `🥡 TAKEAWAY · Order #${o.id}`;
      $("#confirm-breakdown").innerHTML =
        `<div class="row muted"><span>Subtotal</span><span>${inr(o.subtotal)}</span></div>
         <div class="row muted"><span>GST (${o.gstPercent}%)</span><span>${inr(o.gstAmount)}</span></div>`;
      $("#confirm-total").textContent = inr(o.total);
      $("#confirm-bill").textContent = `Please show order number ${o.id} at the counter and pay ${inr(o.total)}.${o.contactNumber ? ` We may call ${o.contactNumber} to confirm your order.` : ""}`;
      $("#confirm-status").textContent = "⏳ Your order is being prepared — keep this page open, we will pop up here when it is ready.";
      try { localStorage.setItem("takeawayContact", o.contactNumber || contactNumber); } catch { /* private mode */ }
      $("#confirm-hint").classList.add("hidden");
      $("#order-more").classList.add("hidden");
    } else {
      $("#confirm-title").textContent = `Order #${o.id} · Table ${o.table}`;
      $("#confirm-breakdown").innerHTML = "";
      $("#confirm-total").textContent = inr(o.total) + (o.gstAmount ? ` (incl. GST ${inr(o.gstAmount)})` : "");
      $("#confirm-bill").textContent = `Your table's running bill so far: ${inr(data.billTotal)} (all orders at this table combine into one bill).`;
    }
    cart.clear();
    $("#note").value = "";
    renderMenu();
    show("confirm-view");
  } catch (err) {
    $("#checkout-error").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = btnLabel;
  }
}

document.addEventListener("click", (e) => {
  const add = e.target.closest("[data-add]");
  const dec = e.target.closest("[data-dec]");
  const chip = e.target.closest("[data-cat]");
  if (add) cart.set(add.dataset.add, Math.min(20, (cart.get(add.dataset.add) || 0) + 1));
  if (dec) {
    const q = (cart.get(dec.dataset.dec) || 0) - 1;
    q <= 0 ? cart.delete(dec.dataset.dec) : cart.set(dec.dataset.dec, q);
  }
  if (chip) category = chip.dataset.cat;
  if (add || dec || chip) { renderChips(); renderMenu(); }
});

function clearSearch() {
  query = "";
  $("#menu-search").value = "";
  $("#search-clear").classList.add("hidden");
  renderMenu();
}
$("#menu-search").addEventListener("input", (e) => {
  query = e.target.value;
  $("#search-clear").classList.toggle("hidden", query.trim() === "");
  renderMenu();
});
$("#search-clear").addEventListener("click", () => { clearSearch(); $("#menu-search").focus(); });
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-clear-search]")) clearSearch();
});

$("#view-cart").addEventListener("click", () => { renderCheckout(); show("checkout-view"); });
$("#back-to-menu").addEventListener("click", () => show("menu-view"));
$("#place-order").addEventListener("click", placeOrder);
$("#order-more").addEventListener("click", () => show("menu-view"));

(async function init() {
  if (takeaway) {
    document.title = "The Urban Fork — Takeaway Menu · WEBBORA sample";
    $("#table-label").textContent = "🥡 Takeaway · Order from the counter or from home — your order number comes right after you order.";
    $("#checkout-title").textContent = "Your takeaway order";
    $("#contact-wrap").classList.remove("hidden"); // contact number required
    try { $("#contact-number").value = localStorage.getItem("takeawayContact") || ""; } catch { /* private mode */ }
    $("#call-waiter").classList.add("hidden"); // no waiter for takeaway
    $("#call-status").classList.add("hidden");
  } else if (!Number.isInteger(table) || table < 1) {
    $("#table-label").textContent = "Please scan the QR code on your table to open its menu.";
    return;
  } else {
    $("#table-label").textContent = `Table ${table} · Scan, order, relax — no waiting for a waiter.`;
  }
  try {
    const res = await fetch("/api/menu");
    const data = await res.json();
    menu = data.menu;
    gstPercent = Number(data.gstPercent) || 0;
    locationCheckEnabled = !takeaway && data.locationCheck?.enabled === true;
    if (locationCheckEnabled) $("#location-note").classList.remove("hidden");
    if (!takeaway && table > data.tableCount) {
      $("#table-label").textContent = "This table number does not exist. Please scan the QR on your table.";
      return;
    }
    renderChips();
    renderMenu();
  } catch {
    $("#table-label").textContent = "Menu could not load. Please check your connection and refresh.";
  }
})();

// Broken dish photo -> placeholder (no inline handlers, CSP-safe).
document.addEventListener("error", (e) => {
  const img = e.target.closest?.("[data-photo-fallback]");
  if (img) img.outerHTML = `<div class="dish-photo placeholder" aria-hidden="true">🍽</div>`;
}, true);

// ---- Call waiter ----
let callCooldownUntil = 0;
$("#call-waiter").addEventListener("click", async () => {
  const btn = $("#call-waiter");
  const status = $("#call-status");
  if (!Number.isInteger(table) || table < 1) { status.textContent = "Please scan the QR code on your table first."; return; }
  if (Date.now() < callCooldownUntil) return;
  btn.disabled = true;
  status.textContent = "Calling waiter…";
  try {
    const res = await fetch("/api/call-waiter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ table }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not call the waiter. Please try again.");
    callCooldownUntil = Date.now() + 60000;
    btn.textContent = "✓ Waiter called";
    status.textContent = `Waiter has been called to Table ${table}. Please wait a moment.`;
    setTimeout(() => { btn.disabled = false; btn.textContent = "🔔 Call waiter"; }, 60000);
  } catch (err) {
    status.textContent = err.message;
    btn.disabled = false;
  }
});

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-veg]");
  if (!btn) return;
  vegFilter = btn.dataset.veg;
  document.querySelectorAll("[data-veg]").forEach((b) => b.classList.toggle("active", b === btn));
  renderMenu();
});

// ---- Takeaway "order ready" popup ----
// Polls ONLY this customer's own order (private token) every 2 seconds.
// When admin taps "Prepared ✓", status becomes "ready" and the popup
// shows with the order number. Stops after ready/handed-over.
let readyPollTimer = null;
let readyPopupShownFor = null;
function showReadyPopup(order) {
  if (readyPopupShownFor === order.id) return;
  readyPopupShownFor = order.id;
  $("#ready-modal-title").textContent = "Your order is ready!";
  $("#ready-modal-text").textContent =
    `🥡 TAKEAWAY · Order #${order.id} is prepared. Please come to the counter, show order number ${order.id} and collect it.`;
  $("#ready-modal").classList.remove("hidden");
  const status = $("#confirm-status");
  if (status) status.textContent = `✅ Order #${order.id} is ready — please collect it from the counter.`;
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}
function watchTakeawayOrder(orderId, token) {
  clearInterval(readyPollTimer);
  const check = async () => {
    try {
      const res = await fetch(`/api/order/${orderId}?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      if (res.status === 404) {
        // Order gone (close-day cleared it): stop polling for good.
        clearInterval(readyPollTimer);
        try { localStorage.removeItem("takeawayOrder"); } catch { /* ignore */ }
        return;
      }
      if (!res.ok) return; // transient — next poll retries
      const { order } = await res.json();
      if (order.status === "ready") {
        showReadyPopup(order);
        clearInterval(readyPollTimer);
      } else if (order.status === "served") {
        clearInterval(readyPollTimer);
        try { localStorage.removeItem("takeawayOrder"); } catch { /* ignore */ }
      } else {
        const status = $("#confirm-status");
        if (status && !$("#confirm-view").classList.contains("hidden")) {
          status.textContent = order.status === "preparing"
            ? `👨‍🍳 Order #${order.id} is being prepared — keep this page open, we will pop up here when it is ready.`
            : `⏳ Order #${order.id} received — keep this page open, we will pop up here when it is ready.`;
        }
      }
    } catch { /* offline moment — next poll retries */ }
  };
  check();
  readyPollTimer = setInterval(check, 2000);
}
$("#ready-modal-close").addEventListener("click", () => $("#ready-modal").classList.add("hidden"));
// Returning takeaway customer (page reload / reopened): show their
// order number + bill again (not a blank menu) and resume watching so
// the ready popup still reaches them. Handed-over orders clear away.
if (takeaway) {
  (async () => {
    try {
      const saved = JSON.parse(localStorage.getItem("takeawayOrder") || "null");
      if (!saved?.id || !saved?.token) return;
      const res = await fetch(`/api/order/${saved.id}?token=${encodeURIComponent(saved.token)}`, { cache: "no-store" });
      if (!res.ok) { try { localStorage.removeItem("takeawayOrder"); } catch { /* ignore */ } return; }
      const { order: o } = await res.json();
      if (o.status === "served") { try { localStorage.removeItem("takeawayOrder"); } catch { /* ignore */ } return; }
      $("#confirm-items").innerHTML = o.items
        .map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.price * i.qty)}</li>`).join("");
      $("#confirm-title").textContent = `🥡 TAKEAWAY · Order #${o.id}`;
      $("#confirm-breakdown").innerHTML =
        `<div class="row muted"><span>Subtotal</span><span>${inr(o.subtotal)}</span></div>
         <div class="row muted"><span>GST (${o.gstPercent}%)</span><span>${inr(o.gstAmount)}</span></div>`;
      $("#confirm-total").textContent = inr(o.total);
      $("#confirm-bill").textContent = `Please show order number ${o.id} at the counter and pay ${inr(o.total)}.${o.contactNumber ? ` We may call ${o.contactNumber} to confirm your order.` : ""}`;
      $("#confirm-status").textContent = o.status === "ready"
        ? `✅ Order #${o.id} is ready — please collect it from the counter.`
        : `⏳ Order #${o.id} received — keep this page open, we will pop up here when it is ready.`;
      $("#confirm-hint").classList.add("hidden");
      const again = $("#order-more");
      again.textContent = "Place another order";
      again.classList.remove("hidden");
      show("confirm-view");
      if (o.status === "ready") showReadyPopup(o);
      watchTakeawayOrder(saved.id, saved.token);
    } catch { /* offline — menu still loads */ }
  })();
}
