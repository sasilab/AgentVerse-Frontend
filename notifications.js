/* ===================================================================
   notifications.js — Browser notifications + background polling.
   Direct adaptation of BreezyBuddy's pattern. Permission requested via
   in-chat banner AFTER first successful agent reply, not on page load.
   =================================================================== */

(function () {
  const DISMISS_KEY = "av-notif-banner-dismissed";
  const INITIAL_POLL_DELAY_MS = 30 * 1000;
  const UNHEALTHY = ["poor", "very_poor", "extremely_poor"];

  let pollTimer = null;
  let swReady = false;
  let lastPollMs = 0;
  let nextPollAtMs = 0;

  // ---------- service worker ----------

  async function registerSW() {
    if (!("serviceWorker" in navigator)) {
      setSettingsStatus("Background notifications aren't supported. Keep the tab open for alerts.", "warn");
      return null;
    }
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      swReady = true;
      return reg;
    } catch (err) {
      console.warn("[AgentVerse] SW registration failed:", err);
      return null;
    }
  }

  // ---------- permission ----------

  function permissionState() {
    if (!("Notification" in window)) return "unsupported";
    return Notification.permission; // "default" | "granted" | "denied"
  }

  function isBannerDismissed() {
    try { return sessionStorage.getItem(DISMISS_KEY) === "1"; }
    catch { return false; }
  }
  function markBannerDismissed() {
    try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch {}
  }

  function setSettingsStatus(text, kind) {
    const status = document.getElementById("notif-status");
    if (!status) return;
    status.className = "inline-status " + (kind || "");
    status.textContent = text;
  }

  function showPermissionBanner() {
    const chat = document.getElementById("chat");
    if (!chat || document.getElementById("perm-banner-row")) return false;

    const row = document.createElement("div");
    row.className = "message-row bot"; row.id = "perm-banner-row";

    const banner = document.createElement("div");
    banner.className = "bubble bot permission-banner";
    banner.innerHTML =
      '<span class="banner-text">💡 Want a heads-up when the air gets unhealthy, even when this tab is in the background?</span>' +
      '<div class="banner-actions">' +
      '  <button type="button" class="banner-btn banner-btn-primary" data-action="enable">Enable Alerts</button>' +
      '  <button type="button" class="banner-btn banner-btn-dismiss" data-action="dismiss">Not now</button>' +
      "</div>";

    const replaceWithMessage = (text, kind) => {
      banner.classList.add("permission-banner-resolved");
      banner.innerHTML = ""; banner.textContent = text;
      if (kind === "ok") setSettingsStatus("✓ Alerts enabled.", "ok");
      else setSettingsStatus("Alerts off. You'll still see them in chat while the tab is open.", "warn");
    };

    banner.querySelector('[data-action="enable"]').addEventListener("click", async () => {
      markBannerDismissed();
      try {
        const result = await Notification.requestPermission();
        if (result === "granted") replaceWithMessage("✓ Got it — I'll alert you in the background.", "ok");
        else replaceWithMessage("No worries — alerts stay in the chat.", "warn");
      } catch {
        replaceWithMessage("Couldn't request permission. Try again later.", "warn");
      }
    });
    banner.querySelector('[data-action="dismiss"]').addEventListener("click", () => {
      markBannerDismissed(); row.remove();
    });

    row.appendChild(banner); chat.appendChild(row);
    chat.scrollTop = chat.scrollHeight;
    return true;
  }

  function maybeOfferPermission() {
    if (permissionState() !== "default") return;
    if (isBannerDismissed()) return;
    showPermissionBanner();
  }

  // ---------- send a notification ----------
  // A single shared tag means each new nudge REPLACES the previous one in
  // the OS notification tray — never a stack. `renotify: true` lets the OS
  // re-buzz / re-vibrate even though it's the same tag.
  const NUDGE_TAG = "agentverse-nudge";

  function sendBrowserNotification(title, body) {
    // Legacy entry kept for AQI alerts — same tag so AQI nudges and diet
    // nudges replace each other rather than stacking. Caller can override
    // if they want a different tag for some future episode.
    fireNudgeNotification({ title, body });
  }

  // Primary nudge-notification entry. `msgId` is the chat-bubble id the SW
  // should scroll to when the user taps the notification body. `food`,
  // `city`, `tipId` get baked into `notification.data` so the SW can POST
  // /api/feedback directly when the user taps the 👍 / 👎 action button —
  // no app open needed.
  function fireNudgeNotification({ title, body, msgId, source, food, city, tipId }) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    // Respect the Settings toggle even when the browser-level permission is
    // granted. The chat bubble has already been added — this only gates the
    // OS-level notification.
    const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
    if ((prefs.preferences || {}).notifications_enabled === false) return;
    const icon = "./icon.svg";
    const data = {
      msgId: msgId || "",
      source: source || "nudge",
      ts: Date.now(),
      // Feedback payload — read by sw.js::notificationclick when an action
      // button is tapped. Keep field names matching POST /api/feedback.
      food: food || "",
      city: city || "",
      tipId: tipId || "",
    };
    if (swReady && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification(title, {
          body, icon, badge: icon,
          tag: NUDGE_TAG, renotify: true,
          data,
          // Android Chrome + desktop Chrome/Edge render these as inline
          // action buttons. iOS Safari ignores `actions` silently — the
          // in-chat 👍 👎 ⏭️ row remains the fallback there.
          actions: [
            { action: "like",    title: "👍 Like" },
            { action: "dislike", title: "👎 Nah" },
          ],
        });
      });
    } else {
      // Non-SW fallback. `new Notification()` does NOT support `actions`,
      // so we just show the body — feedback has to go through the in-chat
      // buttons in this path.
      try {
        const n = new Notification(title, { body, icon, tag: NUDGE_TAG, data });
        n.onclick = () => {
          window.focus();
          if (msgId && window.scrollToMessage) window.scrollToMessage(msgId);
        };
      } catch (e) { console.warn("[AgentVerse] notification failed:", e); }
    }
  }

  // ---------- poll ----------

  function shouldNotify(data) {
    const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
    const inner = prefs.preferences || {};
    if (inner.notifications_enabled === false) return false;
    if (!data || !data.aqi_level) return false;
    if (UNHEALTHY.includes(data.aqi_level)) return true;
    // Numeric threshold override (slider in settings)
    const aqi = (data.pollution && data.pollution.european_aqi) || 0;
    const threshold = inner.notify_aqi_threshold || 100;
    return aqi >= threshold;
  }

  async function pollOnce() {
    lastPollMs = Date.now();
    try {
      const resp = await fetch("/api/nudge", { method: "POST" });
      if (!resp.ok) return;
      const data = await resp.json();
      if (window.AVApp && window.AVApp.refreshAqiPill) window.AVApp.refreshAqiPill();
      if (data.skipped || !data.meme) return;

      // handleIncomingNudge appends the chat bubble AND fires the single
      // OS notification (replace-by-tag) with the bubble's msgId baked in.
      // It also respects Notification.permission — if the user hasn't
      // granted it, only the bubble appears (chat = history).
      if (window.handleIncomingNudge) window.handleIncomingNudge(data, { source: "poll" });

      // Background-mode UX extras (in-tab floating widget). These don't
      // duplicate the notification — they're the in-tab toast.
      const inBgMode = !!(window.AVApp && window.AVApp.isBackgroundMode && window.AVApp.isBackgroundMode());
      if (inBgMode) {
        if (window.AVApp && window.AVApp.showNudgeToast) window.AVApp.showNudgeToast(data.meme);
        if (window.AVApp && window.AVApp.flashWidget) window.AVApp.flashWidget();
      }
    } catch (err) {
      console.debug("[AgentVerse] /api/nudge failed:", err.message);
    }
  }

  // Helper exposed for the non-SW notification onclick fallback above.
  window.scrollToMessage = window.scrollToMessage || function (id) {
    const el = document.getElementById(id);
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  function getNextPollAt() { return nextPollAtMs; }

  async function forcePollNow() {
    console.info("[AgentVerse] Manual nudge check triggered.");
    await pollOnce();
    if (enabled()) schedulePoll(intervalMs());
  }

  function intervalMs() {
    const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
    const inner = prefs.preferences || {};
    const min = inner.nudge_interval_minutes;
    return Math.max(5, parseInt(min, 10) || 60) * 60 * 1000;
  }

  function enabled() {
    const prefs = (window.AVSettings && window.AVSettings.getCached()) || {};
    return (prefs.preferences || {}).notifications_enabled !== false;
  }

  function schedulePoll(delayMs) {
    stopLoop();
    if (!enabled()) { nextPollAtMs = 0; return; }
    nextPollAtMs = Date.now() + delayMs;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await pollOnce();
      schedulePoll(intervalMs());
    }, delayMs);
  }

  function startLoop()  { schedulePoll(INITIAL_POLL_DELAY_MS); }
  function stopLoop()   { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } nextPollAtMs = 0; }
  function restart()    { startLoop(); }

  // ---------- init ----------

  async function init() {
    await registerSW();
    const status = document.getElementById("notif-status");
    if (status && !status.textContent) {
      const perm = permissionState();
      if (perm === "granted")     { status.className = "inline-status ok"; status.textContent = "✓ Alerts enabled."; }
      else if (perm === "denied") { status.className = "inline-status warn"; status.textContent = "Alerts blocked in your browser. You'll see them in chat while the tab is open."; }
      else                        { status.className = "inline-status"; status.textContent = "Alerts haven't been requested yet — chat with the agent first."; }
    }
    startLoop();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && enabled() && Date.now() - lastPollMs > intervalMs()) {
        pollOnce();
      }
    });
  }

  window.AVNotifications = {
    init, restart, sendBrowserNotification, fireNudgeNotification,
    maybeOfferPermission, getNextPollAt, forcePollNow,
  };
})();
