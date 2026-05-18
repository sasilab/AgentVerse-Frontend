/* Settings store — localStorage-backed, with sensible defaults.
 * Exposes window.AV_Settings = { get, save, openDialog }.
 */

(function () {
  const KEY = "agentverse:settings:v1";

  const DEFAULTS = {
    backend: "http://localhost:8000",
    city: "",           // blank = auto-detect via geo / ipinfo
    pollMinutes: 30,
    notifications: true,
  };

  function get() {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY) || "{}");
      return { ...DEFAULTS, ...stored };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function save(next) {
    localStorage.setItem(KEY, JSON.stringify(next));
    // Mirror into the service worker cache so periodic-sync background
    // checks can read the same config without a page being open.
    if ("caches" in window) {
      caches.open("agentverse-v1").then((c) =>
        c.put(
          "agentverse-config",
          new Response(JSON.stringify(next), {
            headers: { "content-type": "application/json" },
          })
        )
      );
    }
  }

  function openDialog() {
    const dlg = document.getElementById("settings");
    const cfg = get();
    document.getElementById("set-backend").value = cfg.backend;
    document.getElementById("set-city").value = cfg.city;
    document.getElementById("set-poll").value = cfg.pollMinutes;
    document.getElementById("set-notif").checked = cfg.notifications;
    dlg.showModal();

    dlg.addEventListener(
      "close",
      () => {
        if (dlg.returnValue !== "save") return;
        save({
          backend: document.getElementById("set-backend").value.trim().replace(/\/$/, ""),
          city: document.getElementById("set-city").value.trim(),
          pollMinutes: Math.max(5, parseInt(document.getElementById("set-poll").value, 10) || 30),
          notifications: document.getElementById("set-notif").checked,
        });
        // Reload so polling re-arms with new settings.
        location.reload();
      },
      { once: true }
    );
  }

  window.AV_Settings = { get, save, openDialog, DEFAULTS };
})();
