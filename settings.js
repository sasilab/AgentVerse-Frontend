/* ===================================================================
   settings.js — Settings panel UI + auto-save engine.
   Adapted directly from BreezyBuddy. Same DNA: every field saves on
   change, debounced text inputs, sticky save indicator, per-field toast.
   =================================================================== */

(function () {
  // Fallback personality list — replaced by /api/personalities on init.
  let PERSONALITIES = [
    { id: "sarcastic_meme",  name: "Sarcastic Meme",  preview: "Dei thambi, AQI 342 nu paatha vaya senjutu 🤢" },
  ];

  // Common models per provider — populated into the Model field's <datalist>
  // so the user can pick from a dropdown OR type their own.
  const MODELS_PER_PROVIDER = {
    groq:   ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "mixtral-8x7b-32768"],
    gemini: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-1.5-pro", "gemini-1.5-flash"],
    openai: ["gpt-4o-mini", "gpt-4o", "gpt-4-turbo", "gpt-3.5-turbo"],
    claude: ["claude-3-5-sonnet-20241022", "claude-3-5-haiku-20241022"],
    ollama: ["llama3.2", "mistral", "qwen2.5", "phi3"],
  };

  function populateModelDatalist(provider) {
    const dl = document.getElementById("model-suggestions");
    if (!dl) return;
    dl.innerHTML = "";
    for (const m of MODELS_PER_PROVIDER[provider] || []) {
      const opt = document.createElement("option");
      opt.value = m;
      dl.appendChild(opt);
    }
  }

  // When the user switches provider, auto-fill the Model field with the
  // recommended default IF it's empty. Don't overwrite something the user
  // already typed — they may have a specific model in mind.
  function autofillModelIfEmpty(provider) {
    const el = document.getElementById("set-model");
    if (!el || el.value.trim()) return;
    const list = MODELS_PER_PROVIDER[provider] || [];
    if (list.length) el.value = list[0];
  }

  const TEXT_DEBOUNCE_MS = 500;
  const TOAST_MS = 1500;

  const $ = (sel) => document.querySelector(sel);

  let cached = null;
  let pendingTimer = null;
  let pendingFieldEl = null;
  let testInFlight = false;
  let testQueued = false;
  let hydrated = false;

  // ---------- panel open/close ----------

  function openPanel() {
    $("#settings-panel").classList.add("open");
    $("#settings-overlay").classList.remove("hidden");
    requestAnimationFrame(() => $("#settings-overlay").classList.add("visible"));
    document.body.style.overflow = "hidden";
    updateLocationHighlight();
  }

  function closePanel() {
    $("#settings-panel").classList.remove("open");
    $("#settings-overlay").classList.remove("visible");
    setTimeout(() => $("#settings-overlay").classList.add("hidden"), 200);
    document.body.style.overflow = "";
  }

  // ---------- render ----------

  function renderPersonalityCards(selectedId) {
    const grid = $("#personality-grid");
    grid.innerHTML = "";
    for (const p of PERSONALITIES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "personality-card" + (p.id === selectedId ? " selected" : "");
      btn.dataset.id = p.id;
      btn.innerHTML =
        `<div class="pname">${p.name}</div>` +
        `<div class="ppreview">"${p.preview}"</div>`;
      btn.addEventListener("click", () => {
        document.querySelectorAll(".personality-card").forEach((c) => c.classList.remove("selected"));
        btn.classList.add("selected");
        autoSaveNow(grid);
      });
      grid.appendChild(btn);
    }
  }

  function hydrateForm(prefs) {
    cached = prefs;
    $("#set-provider").value = prefs.provider || "groq";
    populateModelDatalist($("#set-provider").value);
    $("#set-model").value = prefs.model || "";
    autofillModelIfEmpty($("#set-provider").value);
    $("#set-apikey").value = prefs.api_key || "";
    $("#set-baseurl").value = prefs.base_url || "";
    toggleBaseUrlField();

    const inner = prefs.preferences || {};
    $("#set-notif").checked = inner.notifications_enabled !== false;
    $("#set-interval").value = String(inner.nudge_interval_minutes || 60);
    $("#set-threshold").value = inner.notify_aqi_threshold || 100;
    $("#threshold-value").textContent = $("#set-threshold").value;
    $("#set-bgmode").checked = inner.background_mode === true;

    document.querySelectorAll('input[name="sensitive"]').forEach((cb) => {
      cb.checked = (inner.sensitive_groups || []).includes(cb.value);
    });

    // Health Profile (EP02+) — gracefully no-op if backend didn't return it
    // and the fields don't exist in the DOM. Both branches must hold.
    const hp = prefs.health_profile || {};
    document.querySelectorAll('input[name="hp-condition"]').forEach((cb) => {
      cb.checked = (hp.conditions || []).includes(cb.value);
    });
    document.querySelectorAll('input[name="hp-diet"]').forEach((r) => {
      r.checked = r.value === (hp.diet || "");
    });
    document.querySelectorAll('input[name="hp-goal"]').forEach((r) => {
      r.checked = r.value === (hp.goal || "");
    });
    document.querySelectorAll('input[name="hp-allergy"]').forEach((cb) => {
      cb.checked = (hp.allergies || []).includes(cb.value);
    });

    document.querySelectorAll('input[name="language"]').forEach((r) => {
      r.checked = r.value === (prefs.language || "Tanglish");
    });

    renderPersonalityCards(prefs.personality || "sarcastic_meme");

    const city = prefs.city;
    const coords = prefs.coordinates || {};
    if (city && coords.lat != null) {
      $("#loc-status").className = "inline-status ok";
      $("#loc-status").textContent =
        `Using ${city} (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`;
    } else {
      $("#loc-status").className = "inline-status warn";
      $("#loc-status").textContent = "Location not set yet.";
    }
    $("#set-city").value = city || "";

    updateLocationHighlight();
    hydrated = true;
  }

  function toggleBaseUrlField() {
    const provider = $("#set-provider").value;
    const needs = provider === "ollama";
    $("#baseurl-field").style.display = needs ? "" : "none";
  }

  function collectForm() {
    const sensitive = Array.from(
      document.querySelectorAll('input[name="sensitive"]:checked')
    ).map((cb) => cb.value);
    const language = (document.querySelector('input[name="language"]:checked') || {}).value || "Tanglish";
    const personality = (document.querySelector(".personality-card.selected") || {}).dataset?.id || "sarcastic_meme";

    // Health Profile — collected even when the DOM section is absent, in
    // which case all four arrays/strings stay empty (no harm to EP01).
    const hp_conditions = Array.from(
      document.querySelectorAll('input[name="hp-condition"]:checked')
    ).map((cb) => cb.value);
    const hp_allergies = Array.from(
      document.querySelectorAll('input[name="hp-allergy"]:checked')
    ).map((cb) => cb.value);
    const hp_diet = (document.querySelector('input[name="hp-diet"]:checked') || {}).value || "";
    const hp_goal = (document.querySelector('input[name="hp-goal"]:checked') || {}).value || "";

    return {
      ...cached,
      provider: $("#set-provider").value,
      model: $("#set-model").value.trim(),
      api_key: $("#set-apikey").value,
      base_url: $("#set-baseurl").value.trim(),
      language,
      personality,
      preferences: {
        ...((cached && cached.preferences) || {}),
        notifications_enabled: $("#set-notif").checked,
        nudge_interval_minutes: parseInt($("#set-interval").value, 10) || 60,
        notify_aqi_threshold: parseInt($("#set-threshold").value, 10) || 100,
        sensitive_groups: sensitive,
      },
      health_profile: {
        conditions: hp_conditions,
        diet: hp_diet,
        goal: hp_goal,
        allergies: hp_allergies,
      },
    };
  }

  // ---------- API ----------

  async function loadFromServer() {
    const [settingsResp, personalitiesResp] = await Promise.all([
      fetch("/api/settings"),
      fetch("/api/personalities"),
    ]);
    if (personalitiesResp.ok) {
      const list = await personalitiesResp.json();
      if (Array.isArray(list) && list.length) PERSONALITIES = list;
    }
    const data = await settingsResp.json();
    hydrateForm(data);
    return data;
  }

  async function saveToServer(payload) {
    const resp = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`Save failed (HTTP ${resp.status})`);
    const data = await resp.json();
    cached = data.preferences;
    return cached;
  }

  // ---------- save indicator + toasts ----------

  function setSaveIndicator(state, msg) {
    const el = $("#save-status");
    if (!el) return;
    el.className = "save-indicator " + state;
    if (state === "saving")     el.innerHTML = '<span class="spinner"></span> Saving…';
    else if (state === "saved") el.textContent = "✓ All changes saved";
    else if (state === "error") el.textContent = "✗ " + (msg || "Save failed");
  }

  function showFieldToast(containerEl, text, kind = "ok", ms = TOAST_MS) {
    if (!containerEl) return;
    const existing = containerEl.querySelector(":scope > .field-toast");
    if (existing) existing.remove();
    const toast = document.createElement("span");
    toast.className = `field-toast field-toast-${kind}`;
    toast.textContent = text;
    containerEl.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("fade-out");
      setTimeout(() => toast.remove(), 300);
    }, ms);
  }

  function setStatus(el, kind, text) {
    el.className = "inline-status " + kind;
    el.textContent = text;
  }

  // ---------- auto-save engine ----------

  async function autoSaveNow(fieldEl) {
    if (!hydrated) return;
    setSaveIndicator("saving");
    try {
      const payload = collectForm();
      await saveToServer(payload);
      if (fieldEl) showFieldToast(fieldEl, "✓ Saved", "ok");
      setSaveIndicator("saved");
      updateLocationHighlight();
      if (window.AVNotifications) window.AVNotifications.restart();
    } catch (err) {
      if (fieldEl) showFieldToast(fieldEl, "✗ " + err.message, "err", 3000);
      setSaveIndicator("error", err.message);
    }
  }

  function scheduleAutoSave(fieldEl) {
    pendingFieldEl = fieldEl;
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      const f = pendingFieldEl;
      pendingFieldEl = null;
      autoSaveNow(f);
    }, TEXT_DEBOUNCE_MS);
  }

  function flushAutoSave() {
    if (!pendingTimer) return;
    clearTimeout(pendingTimer);
    pendingTimer = null;
    const f = pendingFieldEl;
    pendingFieldEl = null;
    return autoSaveNow(f);
  }

  // ---------- connection test ----------

  async function autoTestApiKey() {
    if (testInFlight) { testQueued = true; return; }
    const key = $("#set-apikey").value.trim();
    const result = $("#test-conn-result");
    const apikeyField = $("#set-apikey").closest(".field");
    if (!key) {
      result.className = "inline-status"; result.textContent = "";
      apikeyField.classList.remove("invalid");
      return;
    }

    testInFlight = true;
    result.className = "inline-status";
    result.innerHTML = '<span class="spinner"></span> Testing connection…';

    try {
      const resp = await fetch("/api/test-llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: $("#set-provider").value,
          model: $("#set-model").value.trim(),
          api_key: key,
          base_url: $("#set-baseurl").value.trim(),
        }),
      });
      const r = await resp.json();
      if (r.ok) {
        setStatus(result, "ok", `✓ Connected to ${$("#set-provider").value}`);
        apikeyField.classList.remove("invalid");
      } else {
        setStatus(result, "err", `✗ ${r.error}`);
        if (r.category === "auth") apikeyField.classList.add("invalid");
      }
    } catch (err) {
      setStatus(result, "err", `Couldn't reach the test endpoint: ${err.message}`);
    } finally {
      testInFlight = false;
      if (testQueued) { testQueued = false; autoTestApiKey(); }
    }
  }

  // ---------- location ----------

  function hasLocation() {
    return !!(cached && cached.coordinates && cached.coordinates.lat != null);
  }

  function updateLocationHighlight() {
    const section = $("#detect-loc-btn")?.closest(".settings-section");
    if (section) section.classList.toggle("needs-attention", !hasLocation());
  }

  let geoAlreadyDenied = false;

  function detectLocation() {
    const out = $("#loc-status");
    if (!("geolocation" in navigator)) {
      setStatus(out, "err", "Your browser doesn't support geolocation. Type a city below.");
      return;
    }
    if (geoAlreadyDenied) {
      setStatus(out, "warn", "Permission denied earlier — type your city instead.");
      return;
    }
    setStatus(out, "", "Getting your location…");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        cached = cached || {};
        cached.coordinates = { lat, lon, country: (cached.coordinates && cached.coordinates.country) || "" };
        cached.city = cached.city || "Your area";
        try {
          await saveToServer(cached);
          setStatus(out, "ok", `Location set to (${lat.toFixed(2)}, ${lon.toFixed(2)})`);
          setSaveIndicator("saved");
          updateLocationHighlight();
        } catch (err) {
          setStatus(out, "err", `Save failed: ${err.message}`);
        }
      },
      (err) => {
        geoAlreadyDenied = err.code === err.PERMISSION_DENIED;
        setStatus(out, "warn",
          geoAlreadyDenied
            ? "No worries — type your city name below."
            : `Location error: ${err.message}`);
      },
      { timeout: 10000, enableHighAccuracy: false }
    );
  }

  async function geocodeCity() {
    const city = $("#set-city").value.trim();
    const out = $("#loc-status");
    if (!city) { setStatus(out, "warn", "Type a city name first."); return; }
    setStatus(out, "", `Looking up "${city}"…`);
    try {
      const resp = await fetch("/api/geocode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ city }),
      });
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        throw new Error(j.detail || `HTTP ${resp.status}`);
      }
      const r = await resp.json();
      cached = cached || {};
      cached.city = r.city;
      cached.coordinates = { lat: r.lat, lon: r.lon, country: r.country || "" };
      await saveToServer(cached);
      setStatus(out, "ok", `Saved: ${cached.city}${r.country ? ", " + r.country : ""}`);
      setSaveIndicator("saved");
      updateLocationHighlight();
    } catch (err) {
      setStatus(out, "err", err.message);
    }
  }

  // ---------- wiring ----------

  function attachAutoSaveHandlers() {
    ["set-model", "set-baseurl"].forEach((id) => {
      const el = $(`#${id}`);
      const field = el.closest(".field");
      el.addEventListener("input", () => scheduleAutoSave(field));
      el.addEventListener("blur", () => flushAutoSave());
    });

    const apikeyEl = $("#set-apikey");
    const apikeyField = apikeyEl.closest(".field");
    apikeyEl.addEventListener("input", () => scheduleAutoSave(apikeyField));
    apikeyEl.addEventListener("blur", async () => {
      await flushAutoSave();
      if (apikeyEl.value.trim()) autoTestApiKey();
      else { $("#test-conn-result").textContent = ""; apikeyField.classList.remove("invalid"); }
    });

    $("#set-provider").addEventListener("change", (e) => {
      const provider = e.target.value;
      populateModelDatalist(provider);
      autofillModelIfEmpty(provider);
      toggleBaseUrlField();
      autoSaveNow(e.target.closest(".field"));
      if ($("#set-apikey").value.trim()) setTimeout(autoTestApiKey, 250);
    });

    $("#set-notif").addEventListener("change", (e) => autoSaveNow(e.target.closest(".switch-row")));
    $("#set-interval").addEventListener("change", (e) => autoSaveNow(e.target.closest(".field")));

    $("#set-threshold").addEventListener("input", (e) => {
      $("#threshold-value").textContent = e.target.value;
    });
    $("#set-threshold").addEventListener("change", (e) => autoSaveNow(e.target.closest(".field")));

    $("#set-bgmode").addEventListener("change", async (e) => {
      await autoSaveNow(e.target.closest(".switch-row"));
      if (e.target.checked && window.AVApp && window.AVApp.enterBackgroundMode) {
        closePanel(); window.AVApp.enterBackgroundMode();
      } else if (!e.target.checked && window.AVApp && window.AVApp.isBackgroundMode && window.AVApp.isBackgroundMode()) {
        window.AVApp.exitBackgroundMode({ persist: false });
      }
    });

    $("#start-bg-btn").addEventListener("click", async () => {
      $("#set-bgmode").checked = true;
      await autoSaveNow($("#set-bgmode").closest(".switch-row"));
      closePanel();
      if (window.AVApp && window.AVApp.enterBackgroundMode) {
        window.AVApp.enterBackgroundMode();
      }
      const fw = document.getElementById("fw-weather");
      if (fw) {
        fw.textContent = "✓ I'll alert you when the air gets unhealthy. Take it easy!";
        setTimeout(() => {
          if (window.AVApp && window.AVApp.refreshAqiPill) window.AVApp.refreshAqiPill();
        }, 6000);
      }
    });

    document.querySelectorAll('input[name="language"]').forEach((r) => {
      r.addEventListener("change", (e) => autoSaveNow(e.target.closest(".radio-row")));
    });
    document.querySelectorAll('input[name="sensitive"]').forEach((cb) => {
      cb.addEventListener("change", (e) => autoSaveNow(e.target.closest(".checkbox-grid")));
    });
    // Health Profile auto-save — same pattern as the sensitive_groups grid.
    const hpSelectors = [
      'input[name="hp-condition"]',
      'input[name="hp-diet"]',
      'input[name="hp-goal"]',
      'input[name="hp-allergy"]',
    ];
    hpSelectors.forEach((sel) => {
      document.querySelectorAll(sel).forEach((el) => {
        el.addEventListener("change", (e) =>
          autoSaveNow(e.target.closest("fieldset") || e.target.closest(".health-profile-grid")));
      });
    });
  }

  // ---------- init ----------

  async function init() {
    $("#settings-btn").addEventListener("click", openPanel);
    $("#settings-close").addEventListener("click", closePanel);
    $("#settings-overlay").addEventListener("click", closePanel);

    $("#toggle-apikey").addEventListener("click", () => {
      const inp = $("#set-apikey");
      const showing = inp.type === "text";
      inp.type = showing ? "password" : "text";
      $("#toggle-apikey").textContent = showing ? "show" : "hide";
    });

    $("#detect-loc-btn").addEventListener("click", detectLocation);
    $("#city-save-btn").addEventListener("click", geocodeCity);
    $("#set-city").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); geocodeCity(); }
    });
    $("#set-city").addEventListener("blur", (e) => {
      if (e.relatedTarget && e.relatedTarget.id === "city-save-btn") return;
      const v = $("#set-city").value.trim();
      const prev = (cached && cached.city) || "";
      if (v && v.toLowerCase() !== prev.toLowerCase()) geocodeCity();
    });

    try { await loadFromServer(); }
    catch (err) { console.error("Failed to load settings:", err); }

    attachAutoSaveHandlers();
  }

  async function setBackgroundMode(enabled) {
    if (!cached) return;
    cached.preferences = cached.preferences || {};
    cached.preferences.background_mode = !!enabled;
    try { await saveToServer(cached); } catch (e) { console.warn(e); }
    const cb = document.getElementById("set-bgmode");
    if (cb) cb.checked = !!enabled;
  }

  window.AVSettings = {
    init, open: openPanel, close: closePanel,
    getCached: () => cached, refresh: loadFromServer, setBackgroundMode,
  };
})();
