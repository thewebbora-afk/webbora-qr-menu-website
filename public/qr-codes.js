// Table QR codes page — opened from the admin "Table QR codes" button.
// Admin-only: the session token (sessionStorage, same origin) is verified
// server-side via /api/admin/state before any QR is shown. Without a valid
// session this page sends staff back to the password gate.
const $ = (s) => document.querySelector(s);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function makeQr(url) {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  return qr;
}

// Draw the QR onto a canvas (white background + quiet zone + table label)
// and download it as a PNG, e.g. table-5-qr.png.
function downloadQrPng(table, url) {
  const qr = makeQr(url);
  const modules = qr.getModuleCount();
  const cell = 24; // px per module -> crisp print-size PNG
  const quiet = 4; // modules of white border (scanners need this)
  const qrSize = (modules + quiet * 2) * cell;
  const labelH = 110;
  const canvas = document.createElement("canvas");
  canvas.width = qrSize;
  canvas.height = qrSize + labelH;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < modules; r++) {
    for (let c = 0; c < modules; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
    }
  }
  ctx.fillStyle = "#173f2c";
  ctx.textAlign = "center";
  ctx.font = "bold 56px Georgia, serif";
  ctx.fillText(`Table ${table}`, canvas.width / 2, qrSize + 62);
  ctx.fillStyle = "#6b6250";
  ctx.font = "30px Arial, sans-serif";
  ctx.fillText("Scan to see the menu & order", canvas.width / 2, qrSize + 100);
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `table-${table}-qr.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, "image/png");
}

async function load() {
  const token = localStorage.getItem("adminToken") || "";
  let tableCount = 0;
  try {
    const res = await fetch("/api/admin/state", { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error("not logged in");
    tableCount = (await res.json()).tableCount;
  } catch {
    location.replace("/?next=/qr-codes"); // back to the admin password gate
    return;
  }
  $("#qr-example").textContent = `${location.origin}/table/1`;
  $("#qr-grid").innerHTML = Array.from({ length: tableCount }, (_, i) => i + 1)
    .map((n) => {
      const url = `${location.origin}/table/${n}`;
      let svg = "";
      try {
        svg = makeQr(url).createSvgTag({ cellSize: 6, margin: 8, scalable: true });
      } catch {
        svg = `<p class="muted">QR library failed to load — use the link below.</p>`;
      }
      return `<div class="card qr-card">
        <span class="badge">Table ${n}</span>
        <div style="margin:12px 0">${svg}</div>
        <div class="url">${esc(url)}</div>
        <button class="btn gold" type="button" data-download-qr="${n}">⬇ Download PNG</button>
        <p style="margin:10px 0 0"><a class="btn ghost small" href="/table/${n}" target="_blank" rel="noopener">Open table page</a></p>
      </div>`;
    })
    .join("");
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-download-qr]");
  if (!btn) return;
  const n = Number(btn.dataset.downloadQr);
  try {
    downloadQrPng(n, `${location.origin}/table/${n}`);
  } catch {
    alert("Download failed — please refresh and try again.");
  }
});

load();
