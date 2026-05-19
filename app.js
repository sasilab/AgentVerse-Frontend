/* ===================================================================
   app.js — Main chat UI for AgentVerse.
   Direct DNA from BreezyBuddy's app.js, adapted for /api/run.
   =================================================================== */

const $ = (sel) => document.querySelector(sel);

const state = {
  sending: false,
  lastResponse: null,
  firstAgentReplyDone: false,
};

let countdownTimer = null;

// ---------- helpers ----------

// Same sanitizer pattern as BreezyBuddy — strip any LLM-leaked tool-call
// JSON before showing the message in chat.
function stripToolCallBlocks(text) {
  const out = []; let cursor = 0; let i = 0;
  while (i < text.length) {
    if (text[i] !== "{") { i++; continue; }
    let depth = 0, inStr = false, quoteCh = "", escape = false, end = -1;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (escape) { escape = false; continue; }
      if (inStr) {
        if (ch === "\\") escape = true;
        else if (ch === quoteCh) inStr = false;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = true; quoteCh = ch; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end === -1) { i++; continue; }
    const blob = text.slice(i, end + 1);
    if (/['"]tool['"]\s*:/.test(blob)) {
      out.push(text.slice(cursor, i));
      cursor = end + 1;
    }
    i = end + 1;
  }
  out.push(text.slice(cursor));
  return out.join("");
}

function sanitizeForChat(text) {
  if (typeof text !== "string" || !text) return "";
  let s = stripToolCallBlocks(text);
  s = s.replace(/```(?:json)?\s*```/g, "");
  s = s.replace(/""|''/g, "");
  s = s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ");
  return s.trim();
}

function nowStamp() {
  const d = new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

function scrollChatToBottom() {
  const chat = $("#chat");
  requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function levelLabel(level) {
  return (level || "unknown").replace("_", " ");
}

function appendMessage(kind, text, { onRetry, dataStrip } = {}) {
  if (!text) return;
  const row = document.createElement("div");
  row.className = `message-row ${kind === "user" ? "user" : "bot"}`;

  const bubble = document.createElement("div");
  let bubbleClass = "bubble ";
  if (kind === "user")        bubbleClass += "user";
  else if (kind === "safety") bubbleClass += "bot safety";
  else if (kind === "error")  bubbleClass += "bot error";
  else                        bubbleClass += "bot";
  bubble.className = bubbleClass;

  const textNode = document.createElement("span");
  textNode.textContent = text;
  bubble.appendChild(textNode);

  if (dataStrip) {
    const strip = document.createElement("div");
    strip.className = "data-strip";
    strip.innerHTML = dataStrip;
    bubble.appendChild(strip);
  }

  if (onRetry) {
    const btn = document.createElement("button");
    btn.className = "retry-btn";
    btn.textContent = "↻ Retry";
    btn.onclick = onRetry;
    bubble.appendChild(document.createElement("br"));
    bubble.appendChild(btn);
  }

  const meta = document.createElement("span");
  meta.className = "meta"; meta.textContent = nowStamp();
  bubble.appendChild(meta);

  row.appendChild(bubble);
  $("#chat").appendChild(row);
  scrollChatToBottom();
  return bubble;
}

function showTyping(show) {
  $("#typing").classList.toggle("hidden", !show);
  if (show) scrollChatToBottom();
}

// ---------- API ----------

async function postJson(path, body) {
  const resp = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try { detail = (await resp.json()).detail || detail; } catch {}
    throw new Error(detail);
  }
  return resp.json();
}

function hasCityData(data) {
  return data && data.weather && (data.pollution || data.aqi_level);
}

function dataStripHtml(data) {
  const w = data.weather || {}, p = data.pollution || {};
  const level = data.aqi_level || "unknown";
  return `
    <span class="level ${level}">${levelLabel(level)}</span>
    <span>🌡 ${w.temp_c ?? "?"}°C (feels ${w.feels_like_c ?? "?"}°)</span>
    <span>💧 ${w.humidity_pct ?? "?"}%</span>
    <span>🍃 AQI ${p.european_aqi ?? "?"}</span>`;
}

function kindToBubble(kind) {
  if (kind === "safety")   return "safety";
  if (kind === "error")    return "error";
  if (kind === "settings") return "safety";  // gentle yellow nudge bubble
  return "bot";
}

// Send a freeform message (city OR casual OR settings command) to /api/chat.
async function sendChat(rawInput) {
  if (state.sending) return;
  const message = (rawInput || "").trim();
  if (!message) { refreshSavedCity(); return; }

  state.sending = true;
  appendMessage("user", message);
  showTyping(true);
  try {
    const data = await postJson("/api/chat", { message });
    state.lastResponse = data;
    showTyping(false);

    const text = sanitizeForChat(data.message || "");
    const bubble = kindToBubble(data.kind);
    const opts = hasCityData(data) ? { dataStrip: dataStripHtml(data) } : {};
    appendMessage(bubble, text, opts);
    if (hasCityData(data)) refreshAqiPill(data);

    if (!state.firstAgentReplyDone && (bubble === "bot")) {
      state.firstAgentReplyDone = true;
      if (window.AVNotifications && window.AVNotifications.maybeOfferPermission) {
        window.AVNotifications.maybeOfferPermission();
      }
    }
  } catch (err) {
    showTyping(false);
    appendMessage("error", `Couldn't reach the agent: ${err.message}`, {
      onRetry: () => sendChat(rawInput),
    });
  } finally {
    state.sending = false;
  }
}

// Force-refresh the AQI pill for the saved city (no LLM intent step).
// Triggered by: empty submit, AQI-pill click.
async function refreshSavedCity() {
  if (state.sending) return;
  const prefs = window.AVSettings ? window.AVSettings.getCached() : null;
  const city = (prefs && prefs.city) || "";
  if (!city) {
    appendMessage("safety", "I don't know where you are yet! Tap ⚙️ Settings → Location to set your city.");
    return;
  }
  state.sending = true;
  appendMessage("user", `(refresh ${city})`);
  showTyping(true);
  try {
    const data = await postJson("/api/run", { city });
    state.lastResponse = data;
    showTyping(false);
    appendMessage(kindToBubble(data.kind), sanitizeForChat(data.meme || ""),
                  { dataStrip: dataStripHtml(data) });
    refreshAqiPill(data);
  } catch (err) {
    showTyping(false);
    appendMessage("error", `Couldn't reach the agent: ${err.message}`,
                  { onRetry: () => refreshSavedCity() });
  } finally {
    state.sending = false;
  }
}

// Called by notifications.js when a polled /api/nudge returns content.
window.handleIncomingNudge = function (data) {
  if (!data || !data.meme || data.skipped) return;
  const meme = sanitizeForChat(data.meme);
  const kind = data.kind === "safety" ? "safety" : "bot";
  appendMessage(kind, meme, { dataStrip: dataStripHtml(data) });
  refreshAqiPill(data);
};

// ---------- AQI pill + BG card ----------

function refreshAqiPill(data) {
  const pill = $("#aqi-pill");
  const fwWeather = $("#fw-weather"); const fwSunset = $("#fw-sunset");
  const d = data || state.lastResponse;
  if (!d) {
    pill.textContent = "📍 set location";
    pill.title = "Open Settings → Location";
    if (fwWeather) fwWeather.textContent = "Set your location in Settings →";
    return;
  }
  const temp = d.weather && d.weather.temp_c != null ? `${Math.round(d.weather.temp_c)}°C` : "—";
  const aqi = d.pollution && d.pollution.european_aqi != null ? `AQI ${Math.round(d.pollution.european_aqi)}` : "AQI —";
  pill.textContent = `${temp} · ${aqi}`;
  pill.title = `${d.city || ""} — ${levelLabel(d.aqi_level)}`;
  if (fwWeather) fwWeather.textContent = `${d.city || ""}: ${temp} · ${aqi} (${levelLabel(d.aqi_level)})`;
  if (fwSunset)  fwSunset.textContent = d.coords ? `${d.coords.lat.toFixed(2)}, ${d.coords.lon.toFixed(2)} (${d.coords.country})` : "";
}

// ---------- Background Mode ----------

function isBackgroundMode() {
  return document.body.classList.contains("bg-mode");
}

function enterBackgroundMode() {
  document.body.classList.add("bg-mode");
  refreshAqiPill();
  startCountdownTicker();
}

function exitBackgroundMode({ persist = true } = {}) {
  document.body.classList.remove("bg-mode");
  stopCountdownTicker();
  if (persist && window.AVSettings && window.AVSettings.setBackgroundMode) {
    window.AVSettings.setBackgroundMode(false);
  }
}

function flashWidget() {
  const fw = $("#floating-widget"); if (!fw) return;
  fw.classList.remove("flash");
  // eslint-disable-next-line no-unused-expressions
  fw.offsetHeight;
  fw.classList.add("flash");
}

function _notificationsEnabledPref() {
  const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
  return (prefs.preferences || {}).notifications_enabled !== false;
}

function _formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60); const sec = totalSec % 60;
  return min > 0 ? `${min} min ${sec} sec` : `${sec} sec`;
}

function _updateCountdownDisplay() {
  const el = $("#fw-countdown"); if (!el) return;
  if (!_notificationsEnabledPref()) { el.textContent = "Alerts paused — enable in Settings"; return; }
  const nextAt = (window.AVNotifications && window.AVNotifications.getNextPollAt
    && window.AVNotifications.getNextPollAt()) || 0;
  if (!nextAt) { el.textContent = "Next check in: —"; return; }
  const remaining = nextAt - Date.now();
  if (remaining <= 0) { el.textContent = "Checking now…"; return; }
  el.textContent = `Next check in: ${_formatCountdown(remaining)}`;
}

function startCountdownTicker() {
  if (countdownTimer) return;
  _updateCountdownDisplay();
  countdownTimer = setInterval(_updateCountdownDisplay, 1000);
}

function stopCountdownTicker() {
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
}

// ----- in-page nudge toast -----

function showNudgeToast(message) {
  if (!message) return;
  const existing = document.querySelector(".notif-toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.className = "notif-toast";
  toast.setAttribute("role", "alert");
  toast.innerHTML =
    '<div class="toast-icon" aria-hidden="true">💨</div>' +
    '<div class="toast-content">' +
    '  <div class="toast-title">AGENTVERSE</div>' +
    '  <div class="toast-text"></div>' +
    "</div>";
  toast.querySelector(".toast-text").textContent = message;

  const dismiss = () => {
    if (!toast.isConnected) return;
    toast.classList.remove("visible");
    toast.classList.add("fade-out");
    setTimeout(() => toast.remove(), 400);
  };
  toast.addEventListener("click", () => { dismiss(); exitBackgroundMode(); });

  document.body.appendChild(toast);
  // eslint-disable-next-line no-unused-expressions
  toast.offsetHeight;
  toast.classList.add("visible");
  setTimeout(dismiss, 8000);
}

window.AVApp = {
  enterBackgroundMode, exitBackgroundMode, isBackgroundMode,
  flashWidget, refreshAqiPill, showNudgeToast,
};

// ---------- welcome ----------

function openSettingsPanel() {
  if (window.AVSettings && window.AVSettings.open) window.AVSettings.open();
}

function showWelcome() {
  const chat = $("#chat");
  const row = document.createElement("div"); row.className = "message-row bot";
  const bubble = document.createElement("div"); bubble.className = "bubble bot";
  bubble.innerHTML =
    "Hey! I'm AgentVerse 💨\n\n" +
    "I watch the weather + air quality for your city and roast it in your chosen voice — meme, caring, serious, you pick.\n\n" +
    "First time? Tap the " +
    '<button type="button" class="inline-link" data-open-settings>⚙️ gear</button>' +
    " to:\n" +
    "  1) drop in an LLM key (free Groq works great)\n" +
    "  2) set your city\n" +
    "  3) pick a personality + language\n\n" +
    "Then just type a city name (or press Enter for your saved one)." +
    '<span class="meta">' + nowStamp() + "</span>";
  const gearBtn = bubble.querySelector("[data-open-settings]");
  if (gearBtn) gearBtn.addEventListener("click", openSettingsPanel);
  row.appendChild(bubble); chat.appendChild(row);

  const actionRow = document.createElement("div");
  actionRow.className = "chat-action-row";
  const actionBtn = document.createElement("button");
  actionBtn.type = "button"; actionBtn.className = "chat-action-btn";
  actionBtn.textContent = "⚙️ Open Settings";
  actionBtn.addEventListener("click", openSettingsPanel);
  actionRow.appendChild(actionBtn);
  chat.appendChild(actionRow);
  scrollChatToBottom();
}

// ---------- boot ----------

async function boot() {
  const input = $("#composer-input"); const sendBtn = $("#send-btn");
  const submit = () => { const v = input.value; input.value = ""; sendChat(v); };
  sendBtn.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
  });

  if (window.AVSettings) await window.AVSettings.init();
  if (window.AVNotifications) window.AVNotifications.init();

  $("#aqi-pill").addEventListener("click", () => {
    if (!state.sending) refreshSavedCity();
  });

  const openChatBtn = $("#fw-open-chat");
  if (openChatBtn) openChatBtn.addEventListener("click", () => exitBackgroundMode());
  const openSettingsBtn = $("#fw-open-settings");
  if (openSettingsBtn) openSettingsBtn.addEventListener("click", () => {
    if (window.AVSettings && window.AVSettings.open) window.AVSettings.open();
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.type === "focus-chat") {
        if (isBackgroundMode()) exitBackgroundMode();
        window.focus();
      }
    });
  }

  // Dev shortcut: Ctrl+Alt+N forces a nudge poll.
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.altKey && (e.key === "n" || e.key === "N")) {
      e.preventDefault();
      if (window.AVNotifications && window.AVNotifications.forcePollNow) {
        window.AVNotifications.forcePollNow();
      }
    }
  });

  const prefs = window.AVSettings && window.AVSettings.getCached();
  if (prefs && (prefs.preferences || {}).background_mode) enterBackgroundMode();
  else showWelcome();

  refreshAqiPill();
}

document.addEventListener("DOMContentLoaded", boot);
