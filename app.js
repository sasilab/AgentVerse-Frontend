/* ===================================================================
   app.js — Main chat UI for AgentVerse.
   Direct DNA from BreezyBuddy's app.js, adapted for /api/run.
   =================================================================== */

const $ = (sel) => document.querySelector(sel);

const state = {
  sending: false,
  testNudgeInFlight: false,
  lastResponse: null,
  firstAgentReplyDone: false,
  episode: null,  // populated from /api/health on boot; null = EP01-style backend
};

let countdownTimer = null;

// Monotonic counter for stable chat-bubble IDs. Notifications carry the ID
// in their `data` payload; clicking a notification scrolls to that bubble.
let _msgSeq = 0;
function nextMsgId() { _msgSeq += 1; return `msg-${_msgSeq}`; }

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

function appendMessage(kind, text, { onRetry, dataStrip, feedback, notification, msgId, sourcePages, ragMode, methodLabel } = {}) {
  if (!text) return;
  const row = document.createElement("div");
  row.className = `message-row ${kind === "user" ? "user" : "bot"}`;
  // Stable DOM id so notification clicks can scrollIntoView the right bubble.
  const id = msgId || nextMsgId();
  row.id = id;

  const bubble = document.createElement("div");
  let bubbleClass = "bubble ";
  if (kind === "user")          bubbleClass += "user";
  else if (kind === "safety")   bubbleClass += "bot safety";
  else if (kind === "blocked")  bubbleClass += "bot blocked";
  else if (kind === "error")    bubbleClass += "bot error";
  else                          bubbleClass += "bot";
  if (notification) bubbleClass += " notification";
  bubble.className = bubbleClass;

  // Notification bubbles get a small 🔔 prefix so they're visually distinct
  // from a direct reply — same content, different framing.
  if (notification) {
    const tag = document.createElement("span");
    tag.className = "notif-tag";
    tag.textContent = "🔔 Nudge";
    bubble.appendChild(tag);
  }

  const textNode = document.createElement("span");
  textNode.textContent = text;
  bubble.appendChild(textNode);

  if (dataStrip) {
    const strip = document.createElement("div");
    strip.className = "data-strip";
    strip.innerHTML = dataStrip;
    bubble.appendChild(strip);
  }

  // Feedback row is opt-in: only EP02+ backends set feedback_enabled:true on
  // /api/run responses. EP01 never sets it, so the buttons never render.
  if (feedback && feedback.enabled) {
    bubble.appendChild(buildFeedbackRow(feedback));
  }

  // EP03 citation strip: "via Agentic RAG · 📄 Page 12, 45" under the
  // bubble. Either part is optional — Normal RAG with no PDFs gives a
  // mode label but no pages; EP01/EP02 backends supply neither and the
  // strip is silently absent.
  const citeParts = [];
  if (ragMode === "normal")  citeParts.push("via 💬 Normal RAG");
  if (ragMode === "agentic") citeParts.push("via 🧠 Agentic RAG");
  if (methodLabel)           citeParts.push(methodLabel);
  if (sourcePages && sourcePages.length) {
    citeParts.push("📄 Page " + sourcePages.join(", "));
  }
  if (citeParts.length) {
    const cite = document.createElement("span");
    cite.className = "source-pages";
    cite.textContent = citeParts.join(" · ");
    bubble.appendChild(cite);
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
  // Attach the id directly on the returned bubble for callers that want it.
  bubble.dataset.msgId = id;
  return bubble;
}

// Scrolls to a previously appended message by its stable id. Used when the
// user taps an OS notification — the SW posts the id back to us via
// `focus-chat` and we centre the bubble in the viewport.
function scrollToMessage(msgId) {
  if (!msgId) return;
  const el = document.getElementById(msgId);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  // Brief flash so the user's eye lands on the right bubble.
  el.classList.add("scroll-highlight");
  setTimeout(() => el.classList.remove("scroll-highlight"), 1500);
}

// ---------- feedback ----------

// `feedback.food` is the text we send back to the server; `feedback.tipId`
// lets the server tie the signal to a specific recommendation. After any
// click the row dims and shows a brief confirmation — one signal per bubble.
function buildFeedbackRow({ food, tipId, city, method, kuralId }) {
  const row = document.createElement("div");
  row.className = "feedback-row";

  const mkBtn = (signal, glyph, label) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `fb-btn fb-${signal}`;
    b.setAttribute("aria-label", label);
    b.title = label;
    b.textContent = glyph;
    b.addEventListener("click", () => sendFeedback(row, {
      food, tipId, city, signal, method, kuralId,
    }));
    return b;
  };

  row.appendChild(mkBtn("up",   "👍", "I liked this tip"));
  row.appendChild(mkBtn("down", "👎", "Don't suggest this again"));
  row.appendChild(mkBtn("skip", "⏭️", "Skip for now"));
  return row;
}

async function sendFeedback(rowEl, { food, tipId, city, signal, method, kuralId }) {
  if (rowEl.classList.contains("submitted")) return;
  rowEl.classList.add("submitted");
  try {
    const body = { food, tip_id: tipId, city, signal };
    // EP04 extras — backends that don't know about these ignore them.
    if (method) body.method = method;
    if (kuralId) body.kural_id = kuralId;
    await postJson("/api/feedback", body);
    const note = document.createElement("span");
    note.className = "fb-note";
    note.textContent = signal === "up" ? "Thanks — noted 👍"
      : signal === "down" ? "Got it — won't suggest again"
      : "Skipped for now";
    rowEl.appendChild(note);
  } catch (err) {
    rowEl.classList.remove("submitted");
    const note = document.createElement("span");
    note.className = "fb-note fb-error";
    note.textContent = `Couldn't save: ${err.message}`;
    rowEl.appendChild(note);
  }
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
  if (kind === "blocked")  return "blocked";   // friendly redirect, EP02-only
  if (kind === "error")    return "error";
  if (kind === "settings") return "safety";    // gentle yellow nudge bubble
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
    // Episode-specific extras. Each backend ignores body fields it
    // doesn't know about, so adding both is safe across all episodes.
    const body = { message };
    if (window.AVEp03 && document.body.dataset.ep03 === "1") {
      body.rag_mode = window.AVEp03.getMode();
    }
    if (window.AVEp04 && document.body.dataset.ep04 === "1") {
      body.method = window.AVEp04.getMethod();
    }
    const data = await postJson("/api/chat", body);
    state.lastResponse = data;
    showTyping(false);

    const text = sanitizeForChat(data.message || "");
    const bubble = kindToBubble(data.kind);
    const opts = hasCityData(data) ? { dataStrip: dataStripHtml(data) } : {};
    // EP02+ backends set feedback_enabled on city/chat responses.
    if (data.feedback_enabled && bubble === "bot") {
      opts.feedback = {
        enabled: true, food: text, tipId: data.tip_id, city: data.city,
        method: data.method, kuralId: data.kural_id,
      };
    }
    if (data.source_pages && data.source_pages.length) {
      opts.sourcePages = data.source_pages;
    }
    if (data.rag_mode) opts.ragMode = data.rag_mode;
    if (data.method === "prompt") opts.methodLabel = "via 📝 Method 1 (Prompt)";
    else if (data.method === "few_shot") opts.methodLabel = "via 📚 Method 2 (Few-Shot)";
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
    const body = { city };
    if (window.AVEp03 && document.body.dataset.ep03 === "1") {
      body.rag_mode = window.AVEp03.getMode();
    }
    if (window.AVEp04 && document.body.dataset.ep04 === "1") {
      body.method = window.AVEp04.getMethod();
    }
    const data = await postJson("/api/run", body);
    state.lastResponse = data;
    showTyping(false);
    const cleanText = sanitizeForChat(data.meme || "");
    const bubble = kindToBubble(data.kind);
    const opts = { dataStrip: dataStripHtml(data) };
    if (data.feedback_enabled && bubble === "bot") {
      opts.feedback = {
        enabled: true, food: cleanText, tipId: data.tip_id, city: data.city,
        method: data.method, kuralId: data.kural_id,
      };
    }
    if (data.source_pages && data.source_pages.length) {
      opts.sourcePages = data.source_pages;
    }
    if (data.rag_mode) opts.ragMode = data.rag_mode;
    if (data.method === "prompt") opts.methodLabel = "via 📝 Method 1 (Prompt)";
    else if (data.method === "few_shot") opts.methodLabel = "via 📚 Method 2 (Few-Shot)";
    appendMessage(bubble, cleanText, opts);
    refreshAqiPill(data);
  } catch (err) {
    showTyping(false);
    appendMessage("error", `Couldn't reach the agent: ${err.message}`,
                  { onRetry: () => refreshSavedCity() });
  } finally {
    state.sending = false;
  }
}

// Called by notifications.js when a polled /api/nudge returns content,
// and by triggerTestNudge() below. Renders the nudge as a notification-
// style chat bubble (🔔 prefix + subtle highlight) AND, when permission
// is granted, fires a single OS notification that REPLACES any previous
// nudge notification (same `tag`) and scrolls back to this bubble on click.
window.handleIncomingNudge = function (data, { source } = {}) {
  if (!data || !data.meme || data.skipped) return null;
  const meme = sanitizeForChat(data.meme);
  const kind = data.kind === "safety" ? "safety" : "bot";
  const msgId = nextMsgId();

  const opts = { dataStrip: dataStripHtml(data), notification: true, msgId };
  if (data.feedback_enabled && kind === "bot") {
    opts.feedback = {
      enabled: true, food: meme, tipId: data.tip_id, city: data.city,
      method: data.method, kuralId: data.kural_id,
    };
  }
  if (data.source_pages && data.source_pages.length) {
    opts.sourcePages = data.source_pages;
  }
  if (data.rag_mode) opts.ragMode = data.rag_mode;
  if (data.method === "prompt") opts.methodLabel = "via 📝 Method 1 (Prompt)";
  else if (data.method === "few_shot") opts.methodLabel = "via 📚 Method 2 (Few-Shot)";
  appendMessage(kind, meme, opts);
  refreshAqiPill(data);

  // Fire a single OS notification with the bubble's id baked in, plus the
  // feedback payload (food/city/tipId) so 👍 / 👎 action-button taps can
  // POST /api/feedback straight from the SW.
  if (window.AVNotifications && window.AVNotifications.fireNudgeNotification) {
    const title = `Diet nudge: ${data.city || "your city"}`;
    const body = meme.split(/\n+/)[0].slice(0, 140);
    window.AVNotifications.fireNudgeNotification({
      title, body, msgId, source: source || "poll",
      food: meme, city: data.city, tipId: data.tip_id,
    });
  }
  return msgId;
};

// ---------- Test Nudge button ----------
// Tapping calls POST /api/nudge — the same endpoint the background poller
// uses — so the result flows through handleIncomingNudge() and shares the
// notification path. Server-side: each call is a fresh graph invocation
// (reporter at temp 0.6 + randomised candidate pool), so consecutive taps
// give different tips.
async function triggerTestNudge() {
  if (state.testNudgeInFlight) return;
  const btn = $("#test-nudge-btn");
  if (!btn) return;
  state.testNudgeInFlight = true;
  btn.classList.add("loading");
  btn.disabled = true;
  try {
    const data = await postJson("/api/nudge", {});
    if (data && data.skipped) {
      appendMessage("safety",
        data.reason
          ? `Couldn't generate a nudge: ${data.reason}. Tap ⚙️ Settings if your city / key isn't set.`
          : "No saved city yet — tap ⚙️ Settings → Location first.");
      return;
    }
    window.handleIncomingNudge(data, { source: "test-nudge" });
  } catch (err) {
    appendMessage("error", `Test Nudge failed: ${err.message}`, {
      onRetry: () => triggerTestNudge(),
    });
  } finally {
    state.testNudgeInFlight = false;
    btn.classList.remove("loading");
    btn.disabled = false;
  }
}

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

// System pill — a centered, neutral, non-bubble note used by EP03's
// RAG-mode toggle (and available to any future episode that wants to
// surface a brief in-chat status change without it looking like a reply
// from the agent). NOT clickable, NOT a regular message bubble.
function appendSystemPill(text) {
  if (!text) return;
  const chat = $("#chat");
  if (!chat) return;
  const row = document.createElement("div");
  row.className = "system-pill-row";
  const pill = document.createElement("span");
  pill.className = "system-pill";
  pill.textContent = text;
  row.appendChild(pill);
  chat.appendChild(row);
  scrollChatToBottom();
}

window.AVApp = {
  enterBackgroundMode, exitBackgroundMode, isBackgroundMode,
  flashWidget, refreshAqiPill, showNudgeToast, appendSystemPill,
};

// Convenience helpers used by ep04.js's kural picker — same rendering
// path as the regular chat composer. Kept as window functions so ep04.js
// doesn't need to import the message constructors.
window.appendUserMessage = function (text) {
  appendMessage("user", text);
};
window.appendErrorBubble = function (text) {
  appendMessage("error", text);
};

// ---------- welcome ----------

function openSettingsPanel() {
  if (window.AVSettings && window.AVSettings.open) window.AVSettings.open();
}

function showWelcome() {
  const chat = $("#chat");
  const row = document.createElement("div"); row.className = "message-row bot";
  const bubble = document.createElement("div"); bubble.className = "bubble bot";
  // Episode-aware welcome — same gear-button affordance, different copy.
  // Detection mirrors what app.js::boot does for the header swap.
  const isEp04 = document.body.dataset.ep04 === "1";
  const isEp03 = !isEp04 && document.body.dataset.ep03 === "1";
  const isEp02 = !isEp03 && !isEp04 && /EP02|diet/i.test(state.episode || "");
  let body;
  if (isEp04) {
    body =
      "Hey! I'm AgentVerse 🎓\n\n" +
      "I'm your Thirukkural buddy — pick a kural (or paste any one) and " +
      "I'll explain it sarcastically in 2-3 lines of Tanglish, connecting " +
      "ancient Valluvar to modern Tamil life.\n\n" +
      "The headline feature: I compare THREE LLM-customization methods " +
      "side-by-side — 📝 Structured Prompting, 📚 Few-Shot Learning, " +
      "and 🔬 Fine-Tune data collection. 👍 the explanations you love and " +
      "they become both future few-shot anchors AND training data for a " +
      "fine-tune you run yourself (Google AI Studio / OpenAI / Colab).\n\n" +
      "First time? Tap the " +
      '<button type="button" class="inline-link" data-open-settings>⚙️ gear</button>' +
      " to:\n" +
      "  1) drop in an LLM key (free Groq works; Sarvam AI is best for Tanglish)\n" +
      "  2) pick a personality + language\n\n" +
      "Then choose a kural above or type 'kural 314' / 'any kural about anger'.";
  } else if (isEp03) {
    body =
      "Hey! I'm AgentVerse 📄\n\n" +
      "I read your nutrition PDF and explain / roast / coach it in your chosen voice. Upload a chart, ask me about it, or type a city for a personalized food tip.\n\n" +
      "First time? Tap the " +
      '<button type="button" class="inline-link" data-open-settings>⚙️ gear</button>' +
      " to:\n" +
      "  1) drop in an LLM key (free Groq works great)\n" +
      "  2) upload your nutrition PDF (📤 in Settings)\n" +
      "  3) pick a personality + language\n\n" +
      "Switch between [💬 Normal] and [🧠 Agentic] above the chat to see how each handles the same question.";
  } else if (isEp02) {
    body =
      "Hey! I'm AgentVerse 🥗\n\n" +
      "I'm your diet + weather buddy. Tell me a city or chat about your food — I'll tailor tips to the weather, your health profile, and what you've 👍 / 👎 before.\n\n" +
      "First time? Tap the " +
      '<button type="button" class="inline-link" data-open-settings>⚙️ gear</button>' +
      " to:\n" +
      "  1) drop in an LLM key (free Groq works great)\n" +
      "  2) set your city\n" +
      "  3) pick a personality + language + health profile";
  } else {
    body =
      "Hey! I'm AgentVerse 💨\n\n" +
      "I watch the weather + air quality for your city and roast it in your chosen voice — meme, caring, serious, you pick.\n\n" +
      "First time? Tap the " +
      '<button type="button" class="inline-link" data-open-settings>⚙️ gear</button>' +
      " to:\n" +
      "  1) drop in an LLM key (free Groq works great)\n" +
      "  2) set your city\n" +
      "  3) pick a personality + language\n\n" +
      "Then just type a city name (or press Enter for your saved one).";
  }
  bubble.innerHTML = body + '<span class="meta">' + nowStamp() + "</span>";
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

  // Health probe — tells us which episode the backend is, so we can
  // tweak header + placeholder copy. The AQI pill and per-bubble data
  // strip stay either way: diet tips use weather data too. Failure is
  // non-fatal (keep EP01 wording).
  try {
    const r = await fetch("/api/health");
    if (r.ok) {
      const h = await r.json();
      state.episode = (h.episode || "").toString();
      if (/EP04|kural/i.test(state.episode)) {
        // EP04 — Thirukkural Sarcastic Explainer. Different problem domain
        // from EP02/EP03, so we set its own body flag and matching copy.
        document.body.dataset.ep04 = "1";
        input.placeholder = "Type a kural number, paste a kural, or 'random kural'…";
        const title = $("#header-title");
        const subtitle = $("#header-subtitle");
        if (title) title.textContent = "AgentVerse 🎓 Thirukkural Buddy";
        if (subtitle) subtitle.textContent = "ancient wisdom, sarcastic Tanglish explanations";
        if (window.AVEp04 && window.AVEp04.init) await window.AVEp04.init();
      } else if (/EP03|rag/i.test(state.episode)) {
        // EP03 takes precedence over EP02 if both match — it's the strict
        // superset. Flag the body so CSS + ep03.js can light up sections.
        document.body.dataset.ep03 = "1";
        input.placeholder = "Ask about your PDF or type a city…";
        const title = $("#header-title");
        const subtitle = $("#header-subtitle");
        if (title) title.textContent = "AgentVerse 📄 PDF nutrition buddy";
        if (subtitle) subtitle.textContent = "upload a food chart, get smart notifications";
        if (window.AVEp03 && window.AVEp03.init) window.AVEp03.init();
      } else if (/EP02|diet/i.test(state.episode)) {
        input.placeholder = "Tell me your food likes/dislikes or type a city…";
        const title = $("#header-title");
        const subtitle = $("#header-subtitle");
        if (title) title.textContent = "AgentVerse 🥗 your diet buddy";
        if (subtitle) subtitle.textContent = "personalized food tips, weather-aware";
      }
    }
  } catch { /* keep default placeholder */ }

  $("#aqi-pill").addEventListener("click", () => {
    if (!state.sending) refreshSavedCity();
  });

  const testNudgeBtn = $("#test-nudge-btn");
  if (testNudgeBtn) testNudgeBtn.addEventListener("click", triggerTestNudge);

  const openChatBtn = $("#fw-open-chat");
  if (openChatBtn) openChatBtn.addEventListener("click", () => exitBackgroundMode());
  const openSettingsBtn = $("#fw-open-settings");
  if (openSettingsBtn) openSettingsBtn.addEventListener("click", () => {
    if (window.AVSettings && window.AVSettings.open) window.AVSettings.open();
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (!e.data) return;
      // SW posts this when the user taps an OS notification. We focus the
      // tab AND scroll to the bubble that matches the notification's msgId.
      if (e.data.type === "focus-chat") {
        if (isBackgroundMode()) exitBackgroundMode();
        window.focus();
        if (e.data.scrollTo) scrollToMessage(e.data.scrollTo);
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
