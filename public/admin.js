// Admin homepage: password gate -> table QR codes -> orders & bills.
// The session token lives in sessionStorage (cleared when the tab closes)
// and every admin API call is verified again on the server.
const $ = (s) => document.querySelector(s);
const inr = (n) => "₹" + n.toLocaleString("en-IN");
let token = sessionStorage.getItem("adminToken") || "";
let state = null;
let pollTimer = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function login(e) {
  e.preventDefault();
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
    sessionStorage.setItem("adminToken", token);
    $("#password").value = "";
    await enterAdmin();
  } catch (err) {
    $("#login-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function logout() {
  token = "";
  sessionStorage.removeItem("adminToken");
  clearInterval(pollTimer);
  $("#admin").classList.add("hidden");
  $("#gate").classList.remove("hidden");
}

async function enterAdmin() {
  state = await api("/api/admin/state"); // throws if token invalid/expired
  $("#gate").classList.add("hidden");
  $("#admin").classList.remove("hidden");
  render();
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 8000);
}

async function refresh() {
  try {
    state = await api("/api/admin/state");
    render();
  } catch {
    logout();
  }
}

function render() {
  if (!state) return;
  const openBills = state.bills.filter((b) => b.status !== "paid");
  const liveOrders = state.orders.filter((o) => o.status !== "served");
  $("#stats").innerHTML = `
    <div class="stat"><b>${liveOrders.length}</b>Live orders</div>
    <div class="stat"><b>${openBills.length} / ${state.tableCount}</b>Tables busy</div>
    <div class="stat"><b>${inr(openBills.reduce((s, b) => s + b.total, 0))}</b>Open bill total</div>`;
  renderQr();
  renderOrders();
  renderBills();
}

// Each QR encodes the FULL table URL, so scanning opens that table's
// menu directly — no typing, no table picker for the customer.
function renderQr() {
  $("#qr-example").textContent = `${location.origin}/table/1`;
  $("#qr-grid").innerHTML = Array.from({ length: state.tableCount }, (_, i) => i + 1)
    .map((n) => {
      const url = `${location.origin}/table/${n}`;
      let svg = "";
      try {
        const qr = qrcode(0, "M");
        qr.addData(url);
        qr.make();
        svg = qr.createSvgTag({ cellSize: 6, margin: 8, scalable: true });
      } catch {
        svg = `<p class="muted">QR library failed to load — use the link below.</p>`;
      }
      return `<div class="card qr-card">
        <span class="badge">Table ${n}</span>
        <div style="margin:12px 0">${svg}</div>
        <div class="url">${esc(url)}</div>
        <a class="btn ghost small no-print" href="/table/${n}" target="_blank" rel="noopener">Open table page</a>
      </div>`;
    })
    .join("");
}

function orderCard(o) {
  const next = o.status === "placed" ? "preparing" : o.status === "preparing" ? "served" : null;
  return `<div class="card">
    <div class="row">
      <div><strong>Table ${o.table}</strong> · Order #${o.id}
        <span class="pill">${esc(o.status)}</span>
        <div class="muted">${new Date(o.createdAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</div>
      </div>
      <div class="total">${inr(o.total)}</div>
    </div>
    <ul class="items">${o.items.map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.price * i.qty)}</li>`).join("")}</ul>
    ${o.note ? `<p class="muted">Note: ${esc(o.note)}</p>` : ""}
    ${next ? `<div class="actions"><button class="btn small" data-order-status="${o.id}" data-next="${next}">${next === "preparing" ? "Start preparing" : "Mark served"}</button></div>` : ""}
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
          return `<div class="card">
            <div class="row">
              <div><strong>Table ${b.table}</strong> · Bill #${b.id}
                <span class="pill ${b.status}">${b.status === "open" ? "running" : b.status}</span>
                <div class="muted">${orders.length} order${orders.length === 1 ? "" : "s"} combined</div>
              </div>
              <div class="total">${inr(b.total)}</div>
            </div>
            <ul class="items">${lines.map((i) => `<li>${i.qty} × ${esc(i.name)} — ${inr(i.price * i.qty)}</li>`).join("")}</ul>
            <div class="actions">
              ${b.status === "open" ? `<button class="btn small" data-bill-generate="${b.id}">Generate bill</button>` : ""}
              ${b.status !== "paid" ? `<button class="btn gold small" data-bill-pay="${b.id}">Mark paid</button>` : `<span class="muted">Paid ${b.paidAt ? new Date(b.paidAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : ""} — table is free for a fresh bill.</span>`}
            </div>
          </div>`;
        })
        .join("")
    : `<div class="card muted">No bills yet.</div>`;
}

document.addEventListener("click", async (e) => {
  const tab = e.target.closest("[data-tab]");
  if (tab) {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === tab));
    ["qr", "orders", "bills"].forEach((t) => $("#tab-" + t).classList.toggle("hidden", t !== tab.dataset.tab));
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
$("#logout").addEventListener("click", logout);

// Returning staff with a still-valid session skip the gate.
if (token) enterAdmin().catch(logout);
