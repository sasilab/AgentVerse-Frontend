/* ===================================================================
   ep04.js — EP04-specific UI: Kural picker, method selector, side-by-
   side render, training-data counter.

   Everything in here is gated by `body[data-ep04="1"]` which app.js
   sets on boot when /api/health.episode matches /EP04|kural/i. EP01,
   EP02, and EP03 backends never trigger the flag, so this file is
   inert against them — no requests, no DOM changes, nothing.
   =================================================================== */

(function () {
  const $ = (sel) => document.querySelector(sel);

  // Active method on the in-chat toggle. Persists for the session;
  // refreshed from /api/settings.preferences.method on boot.
  let currentMethod = "all";

  // Cached kural list so the dropdown doesn't refetch on every interaction.
  let cachedKurals = [];

  function isEp04() {
    return document.body.dataset.ep04 === "1";
  }

  function getMethod() { return currentMethod; }

  // ---------- Kural picker ----------

  async function loadKurals() {
    if (!isEp04()) return [];
    if (cachedKurals.length) return cachedKurals;
    try {
      const r = await fetch("/api/kurals");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      cachedKurals = await r.json();
    } catch (err) {
      cachedKurals = [];
    }
    return cachedKurals;
  }

  function renderKuralDropdown(items) {
    const sel = $("#kural-select");
    if (!sel) return;
    sel.innerHTML = '<option value="">— Pick a Thirukkural —</option>';
    for (const k of items) {
      const opt = document.createElement("option");
      opt.value = String(k.kural_number);
      // Keep the label compact — number + first 60 chars of the meaning.
      const meaning = (k.literal_meaning || "").slice(0, 70);
      opt.textContent = `#${k.kural_number} — ${meaning}${meaning.length >= 70 ? "…" : ""}`;
      sel.appendChild(opt);
    }
  }

  async function explainSelected({ kuralNumber, tamilText } = {}) {
    if (!isEp04()) return;
    const method = currentMethod;
    const body = { method };
    if (kuralNumber) body.kural_number = kuralNumber;
    else if (tamilText) body.tamil_text = tamilText;
    else return;  // nothing to explain

    appendUserNoticeBubble(kuralNumber, tamilText, method);
    showTyping(true);
    try {
      const r = await fetch("/api/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        let detail = `HTTP ${r.status}`;
        try { detail = (await r.json()).detail || detail; } catch {}
        throw new Error(detail);
      }
      const data = await r.json();
      showTyping(false);
      renderExplainResult(data);
      refreshTrainingCounter();
    } catch (err) {
      showTyping(false);
      window.appendErrorBubble && window.appendErrorBubble(
        `Couldn't explain kural: ${err.message}`);
    }
  }

  function appendUserNoticeBubble(kuralNumber, tamilText, method) {
    const label = kuralNumber
      ? `(explain Kural #${kuralNumber} — method: ${methodLabel(method)})`
      : `(explain pasted kural — method: ${methodLabel(method)})`;
    if (window.appendUserMessage) {
      window.appendUserMessage(label);
    } else {
      // Fallback to direct DOM — same shape as app.js::appendMessage("user", …)
      const chat = $("#chat");
      const row = document.createElement("div");
      row.className = "message-row user";
      const bubble = document.createElement("div");
      bubble.className = "bubble user";
      bubble.textContent = label;
      row.appendChild(bubble);
      chat.appendChild(row);
      chat.scrollTop = chat.scrollHeight;
    }
  }

  function showTyping(show) {
    const t = $("#typing");
    if (!t) return;
    t.classList.toggle("hidden", !show);
  }

  function methodLabel(method) {
    if (method === "prompt") return "📝 Method 1 (Prompt)";
    if (method === "few_shot") return "📚 Method 2 (Few-Shot)";
    return "🔬 All Three";
  }

  function renderExplainResult(data) {
    const chat = $("#chat");
    if (!chat || !data || !data.kural) return;

    const k = data.kural;
    const wrap = document.createElement("div");
    wrap.className = "explain-result";

    // Kural card (header)
    const card = document.createElement("div");
    card.className = "kural-card";
    card.innerHTML = `
      <div class="kural-header">🎓 Thirukkural #${k.kural_number}</div>
      <div class="kural-chapter"></div>
      <pre class="kural-tamil"></pre>
      <div class="kural-translit"></div>
      <div class="kural-meaning"></div>
    `;
    card.querySelector(".kural-chapter").textContent = k.chapter || "";
    card.querySelector(".kural-tamil").textContent = k.tamil_text || "";
    card.querySelector(".kural-translit").textContent = k.transliteration || "";
    card.querySelector(".kural-meaning").textContent = k.literal_meaning || "";
    wrap.appendChild(card);

    // Method results — side-by-side container
    const grid = document.createElement("div");
    grid.className = "explain-methods-grid";

    if (data.method_1) {
      grid.appendChild(buildMethodCard("📝 Method 1 — Structured Prompt",
        data.method_1, data.feedback_enabled));
    }
    if (data.method_2) {
      const m2 = data.method_2;
      const used = m2.examples_used || 0;
      const subtitle = used >= 3
        ? `used ${used} 👍 examples as anchors`
        : "fewer than 3 👍 examples yet — fell back to Method 1";
      grid.appendChild(buildMethodCard("📚 Method 2 — Few-Shot Learning",
        m2, data.feedback_enabled, subtitle));
    }
    wrap.appendChild(grid);

    chat.appendChild(wrap);
    chat.scrollTop = chat.scrollHeight;
  }

  function buildMethodCard(title, result, feedbackEnabled, subtitle) {
    const card = document.createElement("div");
    card.className = "method-card";
    card.innerHTML = `
      <div class="method-title"></div>
      <div class="method-subtitle"></div>
      <div class="method-text"></div>
    `;
    card.querySelector(".method-title").textContent = title;
    const sub = card.querySelector(".method-subtitle");
    if (subtitle) sub.textContent = subtitle; else sub.remove();
    card.querySelector(".method-text").textContent = result.text || "";

    if (feedbackEnabled && result.tip_id) {
      card.appendChild(buildMethodFeedback(result));
    }
    return card;
  }

  function buildMethodFeedback(result) {
    const row = document.createElement("div");
    row.className = "feedback-row method-feedback-row";

    const mk = (signal, glyph, label) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `fb-btn fb-${signal}`;
      b.title = label;
      b.textContent = glyph;
      b.addEventListener("click", () => sendMethodFeedback(row, result, signal));
      return b;
    };
    row.appendChild(mk("up", "👍", "Loved it — save as a Method-2 example"));
    row.appendChild(mk("down", "👎", "Didn't like this style"));
    row.appendChild(mk("skip", "⏭️", "Skip"));
    return row;
  }

  async function sendMethodFeedback(rowEl, result, signal) {
    if (rowEl.classList.contains("submitted")) return;
    rowEl.classList.add("submitted");
    try {
      await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          food: result.text || "",
          signal,
          tip_id: result.tip_id,
          kural_id: result.kural_id,
          method: result.method,
        }),
      });
      const note = document.createElement("span");
      note.className = "fb-note";
      note.textContent = signal === "up"
        ? (result.method === "few_shot"
            ? "Thanks — added to Method-2 anchors & training data 👍"
            : "Thanks — saved to training data 👍")
        : signal === "down" ? "Got it — softer next time"
        : "Skipped for now";
      rowEl.appendChild(note);
      refreshTrainingCounter();
    } catch (err) {
      rowEl.classList.remove("submitted");
      const note = document.createElement("span");
      note.className = "fb-note fb-error";
      note.textContent = `Couldn't save: ${err.message}`;
      rowEl.appendChild(note);
    }
  }

  // ---------- Method selector ----------

  function setMethod(method, { persist = true } = {}) {
    if (!["prompt", "few_shot", "all"].includes(method)) return;
    const prev = currentMethod;
    currentMethod = method;
    document.querySelectorAll(".method-mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.method === method);
    });

    if (persist && window.AVSettings) {
      const prefs = window.AVSettings.getCached() || {};
      prefs.preferences = prefs.preferences || {};
      prefs.preferences.method = method;
      // Fire-and-forget save; settings.js auto-save is the canonical path.
      fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefs),
      }).catch(() => {});

      if (method !== prev && window.AVApp && window.AVApp.appendSystemPill) {
        const msg = {
          prompt: "📝 Switched to Method 1 — Structured Prompting only",
          few_shot: "📚 Switched to Method 2 — Few-Shot Learning (needs 👍 examples)",
          all: "🔬 Switched to All Three — Method 1, Method 2 side-by-side + JSONL training data",
        }[method];
        window.AVApp.appendSystemPill(msg);
      }
    }
  }

  // ---------- Training counter ----------

  async function refreshTrainingCounter() {
    if (!isEp04()) return;
    const badge = $("#training-counter");
    if (!badge) return;
    try {
      const r = await fetch("/api/training-stats");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const s = await r.json();
      const ready = s.ready ? " ✅" : "";
      badge.textContent = `📊 ${s.total_liked}/${s.target} liked${ready}`;
      badge.title = `${s.total_liked} 👍 collected · ${s.total_disliked} 👎 · `
                  + `${s.total_skipped} ⏭️ · target ${s.target} for fine-tuning`;
    } catch {
      badge.textContent = "📊 —/—";
    }
  }

  // ---------- init ----------

  async function init() {
    if (!isEp04()) return;

    document.querySelectorAll("[data-ep04-only]").forEach((el) => {
      el.removeAttribute("aria-hidden");
    });

    // Wire kural dropdown
    const sel = $("#kural-select");
    if (sel) {
      const items = await loadKurals();
      renderKuralDropdown(items);
      sel.addEventListener("change", (e) => {
        const n = parseInt(e.target.value, 10);
        if (!isNaN(n)) explainSelected({ kuralNumber: n });
        e.target.value = "";
      });
    }

    // Wire pasted-kural textarea
    const pasteBtn = $("#kural-paste-btn");
    const pasteArea = $("#kural-paste-area");
    if (pasteBtn && pasteArea) {
      pasteBtn.addEventListener("click", () => {
        const text = (pasteArea.value || "").trim();
        if (!text) return;
        explainSelected({ tamilText: text });
        pasteArea.value = "";
      });
    }

    // Wire Random Kural button
    const randomBtn = $("#kural-random-btn");
    if (randomBtn) {
      randomBtn.addEventListener("click", async () => {
        try {
          const r = await fetch("/api/kural/random");
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const k = await r.json();
          explainSelected({ kuralNumber: k.kural_number });
        } catch (err) {
          window.appendErrorBubble && window.appendErrorBubble(
            `Random pick failed: ${err.message}`);
        }
      });
    }

    // Wire method selector
    document.querySelectorAll(".method-mode-btn").forEach((b) => {
      b.addEventListener("click", () => setMethod(b.dataset.method));
    });

    // Seed method from saved prefs (no pill on init).
    const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
    const method = (prefs.preferences || {}).method || "all";
    setMethod(method, { persist: false });

    // Wire download-JSONL button
    const dlBtn = $("#training-download-btn");
    if (dlBtn) {
      dlBtn.addEventListener("click", () => {
        window.open("/api/training-data", "_blank");
      });
    }

    refreshTrainingCounter();
  }

  window.AVEp04 = { init, getMethod, setMethod, refreshTrainingCounter };
})();
