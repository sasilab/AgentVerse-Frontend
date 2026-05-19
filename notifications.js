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

  function sendBrowserNotification(title, body) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const icon = "./icon.svg";
    if (swReady && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification(title, {
          body, icon, badge: icon, tag: "av-aqi", renotify: true,
        });
      });
    } else {
      try { new Notification(title, { body, icon }); }
      catch (e) { console.warn("[AgentVerse] notification failed:", e); }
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

      if (window.handleIncomingNudge) window.handleIncomingNudge(data);

      const inBgMode = !!(window.AVApp && window.AVApp.isBackgroundMode && window.AVApp.isBackgroundMode());
      if ((document.hidden || inBgMode) && shouldNotify(data)) {
        sendBrowserNotification(
          `Air quality alert: ${data.city}`,
          data.meme.split(/\n+/)[0]
        );
      }
      if (inBgMode) {
        if (window.AVApp && window.AVApp.showNudgeToast) window.AVApp.showNudgeToast(data.meme);
        if (window.AVApp && window.AVApp.flashWidget) window.AVApp.flashWidget();
      }
    } catch (err) {
      console.debug("[AgentVerse] /api/nudge failed:", err.message);
    }
  }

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
    init, restart, sendBrowserNotification,
    maybeOfferPermission, getNextPollAt, forcePollNow,
  };
})();
