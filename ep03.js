/* ===================================================================
   ep03.js — EP03-specific UI: PDF upload, PDFs list, RAG-mode toggle.

   Everything in here is gated by `body[data-ep03="1"]` which app.js
   sets on boot when /api/health.episode matches /EP03|rag/i. EP01 and
   EP02 backends never trigger the flag, so this file is inert against
   them — no requests, no DOM changes, nothing.
   =================================================================== */

(function () {
  const $ = (sel) => document.querySelector(sel);

  // The active mode reflected on the in-chat toggle. Persists for the
  // session; refreshed from /api/settings.preferences.rag_mode on boot.
  let currentMode = "agentic";

  function isEp03() {
    return document.body.dataset.ep03 === "1";
  }

  function getMode() { return currentMode; }

  // ---------- PDF list ----------

  async function refreshPdfList() {
    if (!isEp03()) return;
    const list = $("#pdfs-list");
    if (!list) return;
    try {
      const r = await fetch("/api/pdfs");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const items = await r.json();
      list.innerHTML = "";
      if (!items.length) {
        const li = document.createElement("li");
        li.className = "pdfs-empty";
        li.textContent = "No PDFs uploaded yet. Drop your nutrition chart above ↑";
        list.appendChild(li);
        return;
      }
      for (const it of items) {
        const li = document.createElement("li");
        li.className = "pdf-item";
        li.innerHTML = `
          <div class="pdf-meta">
            <span class="pdf-name"></span>
            <span class="pdf-sub"></span>
          </div>
          <button type="button" class="pdf-delete-btn" title="Delete PDF">✕</button>
        `;
        li.querySelector(".pdf-name").textContent = it.filename;
        const uploaded = it.uploaded_at
          ? new Date(it.uploaded_at * 1000).toLocaleDateString()
          : "—";
        li.querySelector(".pdf-sub").textContent =
          `${it.pages} pages · ${it.chunks_count} chunks · ${uploaded}`;
        li.querySelector(".pdf-delete-btn").addEventListener("click",
          () => deletePdf(it.id, it.filename));
        list.appendChild(li);
      }
    } catch (err) {
      list.innerHTML = `<li class="pdfs-empty">Couldn't load PDFs: ${err.message}</li>`;
    }
  }

  async function uploadPdf(file) {
    if (!isEp03() || !file) return;
    const status = $("#pdf-upload-status");
    status.className = "inline-status";
    status.textContent = `Uploading ${file.name}…`;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await fetch("/api/upload-pdf", { method: "POST", body: fd });
      if (!r.ok) {
        let detail = `HTTP ${r.status}`;
        try { detail = (await r.json()).detail || detail; } catch {}
        throw new Error(detail);
      }
      const data = await r.json();
      status.className = "inline-status ok";
      status.textContent = `✓ ${data.filename} indexed (${data.pages} pages, ${data.chunks_count} chunks).`;
      refreshPdfList();
    } catch (err) {
      status.className = "inline-status err";
      status.textContent = `✗ ${err.message}`;
    }
  }

  async function deletePdf(id, filename) {
    if (!confirm(`Delete "${filename}" and its vectors?`)) return;
    const status = $("#pdf-upload-status");
    try {
      const r = await fetch(`/api/pdfs/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      status.className = "inline-status ok";
      status.textContent = `🗑 Deleted ${filename}`;
      refreshPdfList();
    } catch (err) {
      status.className = "inline-status err";
      status.textContent = `Delete failed: ${err.message}`;
    }
  }

  // ---------- RAG mode toggle ----------

  function setMode(mode, { persist = true } = {}) {
    if (mode !== "normal" && mode !== "agentic") return;
    const prevMode = currentMode;
    currentMode = mode;
    document.querySelectorAll(".rag-mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });
    if (persist && window.AVSettings) {
      const prefs = window.AVSettings.getCached() || {};
      prefs.preferences = prefs.preferences || {};
      prefs.preferences.rag_mode = mode;
      // Fire-and-forget — settings.js auto-save is the canonical write path,
      // so this is a one-shot save for direct toggle interactions only.
      fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefs),
      }).catch(() => {});

      // Only surface a chat pill when the user actually CHANGED the
      // mode by clicking. Skip when the click is on the already-active
      // button (no state change) and when init seeded the toggle from
      // saved prefs (persist=false).
      if (mode !== prevMode && window.AVApp && window.AVApp.appendSystemPill) {
        const msg = mode === "normal"
          ? "💬 Switched to Normal RAG — answers from PDF chunks only"
          : "🧠 Switched to Agentic RAG — PDF + weather + health profile + memory";
        window.AVApp.appendSystemPill(msg);
      }
    }
  }

  // ---------- init ----------

  function init() {
    if (!isEp03()) return;

    // body[data-ep03="1"] is set by app.js on boot. The CSS rule
    // `body:not([data-ep03="1"]) [data-ep03-only] { display:none }`
    // reveals every gated section automatically — we just need to make
    // sure aria stays consistent.
    document.querySelectorAll("[data-ep03-only]").forEach((el) => {
      el.removeAttribute("aria-hidden");
    });

    const fileInput = $("#pdf-upload-input");
    if (fileInput) {
      fileInput.addEventListener("change", (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) uploadPdf(f);
        e.target.value = "";  // allow re-uploading the same name
      });
    }

    document.querySelectorAll(".rag-mode-btn").forEach((b) => {
      b.addEventListener("click", () => setMode(b.dataset.mode));
    });

    // Pull the user's saved default into the toggle.
    const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
    const mode = (prefs.preferences || {}).rag_mode || "agentic";
    setMode(mode, { persist: false });

    refreshPdfList();
  }

  window.AVEp03 = { init, refreshPdfList, getMode, setMode };
})();
