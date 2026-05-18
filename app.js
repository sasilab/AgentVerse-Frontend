/* AgentVerse main app.
 * - Registers the service worker.
 * - Resolves the user's city (geo -> ipinfo -> settings override).
 * - Calls the backend /api/run on open and on a timer.
 * - Renders WhatsApp-style chat bubbles.
 */

(function () {
  const $ = (id) => document.getElementById(id);
  const chat = $("chat");
  const status = $("status");
  let pollTimer = null;

  // ---------- Chat rendering ----------

  function timeNow() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function addBubble(side, html) {
    const b = document.createElement("div");
    b.className = `bubble ${side}`;
    b.innerHTML = html + `<span class="time">${timeNow()}</span>`;
    chat.appendChild(b);
    chat.scrollTop = chat.scrollHeight;
    return b;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function renderResponse(data) {
    const meme = escapeHtml(data.meme || "(no meme)");
    const w = data.weather || {};
    const p = data.pollution || {};
    const level = data.aqi_level || "unknown";
    const dataStrip = `
      <div class="data">
        <span class="level ${level}">${level.replace("_", " ")}</span>
        <span>🌡 ${w.temp_c ?? "?"}°C (feels ${w.feels_like_c ?? "?"}°)</span>
        <span>💧 ${w.humidity_pct ?? "?"}%</span>
        <span>🍃 AQI ${p.european_aqi ?? "?"}</span>
        <span>PM2.5 ${p.pm2_5 ?? "?"}</span>
      </div>`;
    addBubble("in", `<div>${meme}</div>${dataStrip}`);
    window.AV_Notif.maybeNotify(data);
  }

  // ---------- Location resolution ----------

  async function geolocateCity() {
    const cfg = window.AV_Settings.get();
    if (cfg.city) return cfg.city;

    // Try browser geolocation first → reverse-geocode via Open-Meteo.
    if (navigator.geolocation) {
      try {
        const pos = await new Promise((res, rej) =>
          navigator.geolocation.getCurrentPosition(res, rej, { timeout: 5000 })
        );
        const { latitude, longitude } = pos.coords;
        const r = await fetch(
          `https://geocoding-api.open-meteo.com/v1/reverse?latitude=${latitude}&longitude=${longitude}&count=1`
        );
        const j = await r.json();
        const name = j?.results?.[0]?.name;
        if (name) return name;
      } catch { /* fall through to IP */ }
    }
    // Fallback: IP-based.
    try {
      const r = await fetch("https://ipinfo.io/json");
      const j = await r.json();
      if (j.city) return j.city;
    } catch { /* fall through */ }
    return "Chennai";
  }

  // ---------- API ----------

  async function runFor(city) {
    const cfg = window.AV_Settings.get();
    const typing = addBubble("in", `<div class="typing">crewai is thinking about ${escapeHtml(city)}…</div>`);
    try {
      const r = await fetch(`${cfg.backend}/api/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ city }),
      });
      typing.remove();
      if (!r.ok) {
        addBubble("in", `<div>⚠ backend ${r.status}: ${escapeHtml(await r.text())}</div>`);
        return;
      }
      renderResponse(await r.json());
    } catch (e) {
      typing.remove();
      addBubble("in", `<div>⚠ network error: ${escapeHtml(e.message)}</div>`);
    }
  }

  // ---------- Polling ----------

  function armPolling(city) {
    const cfg = window.AV_Settings.get();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => runFor(city), cfg.pollMinutes * 60 * 1000);
  }

  // ---------- Boot ----------

  async function boot() {
    // Service worker for cache + background notifications.
    let reg = null;
    if ("serviceWorker" in navigator) {
      try { reg = await navigator.serviceWorker.register("sw.js"); } catch {}
    }
    await window.AV_Notif.requestPermission();
    await window.AV_Notif.tryPeriodicSync(reg);

    // Persist settings into the SW cache for periodic-sync to read.
    window.AV_Settings.save(window.AV_Settings.get());

    const city = await geolocateCity();
    status.textContent = `auto-detected ${city}`;
    addBubble("out", `<div>${escapeHtml(city)}</div>`);
    await runFor(city);
    armPolling(city);
  }

  // ---------- UI wiring ----------

  $("settings-btn").addEventListener("click", () => window.AV_Settings.openDialog());

  $("composer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const city = $("msg").value.trim();
    if (!city) return;
    $("msg").value = "";
    addBubble("out", `<div>${escapeHtml(city)}</div>`);
    await runFor(city);
    armPolling(city);
  });

  boot();
})();
