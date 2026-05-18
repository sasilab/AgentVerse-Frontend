/* Notifications + polling.
 * - Asks for Notification permission once.
 * - Polls /api/run on a timer (when tab is open).
 * - Forwards to the service worker (so notifications come from the SW,
 *   which also lets them survive a page reload).
 * - Tries Periodic Background Sync — silently noops on browsers that lack it.
 */

(function () {
  const UNHEALTHY = ["poor", "very_poor", "extremely_poor"];

  async function requestPermission() {
    if (!("Notification" in window)) return "unsupported";
    if (Notification.permission === "granted") return "granted";
    if (Notification.permission === "denied") return "denied";
    return await Notification.requestPermission();
  }

  function maybeNotify(data) {
    const cfg = window.AV_Settings.get();
    if (!cfg.notifications) return;
    if (!UNHEALTHY.includes(data.aqi_level)) return;
    if (!("Notification" in window) || Notification.permission !== "granted") return;

    const title = `Air quality alert: ${data.city}`;
    const body =
      `AQI ${data.pollution.european_aqi} (${data.aqi_level}). ` +
      (data.meme.split(/[.!?]/)[0] || "").trim() + ".";

    // Prefer the service worker so notifications work even if the user is
    // looking at another tab. Fallback: in-page Notification.
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: "notify", title, body, tag: "agentverse-aqi",
      });
    } else {
      new Notification(title, { body, icon: "./icon.svg" });
    }
  }

  async function tryPeriodicSync(reg) {
    if (!reg || !("periodicSync" in reg)) return false;
    try {
      const perm = await navigator.permissions.query({ name: "periodic-background-sync" });
      if (perm.state !== "granted") return false;
      const cfg = window.AV_Settings.get();
      await reg.periodicSync.register("agentverse-aqi-check", {
        minInterval: cfg.pollMinutes * 60 * 1000,
      });
      return true;
    } catch {
      return false;
    }
  }

  window.AV_Notif = { requestPermission, maybeNotify, tryPeriodicSync };
})();
