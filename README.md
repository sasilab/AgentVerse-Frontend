# AgentVerse Frontend

A reusable PWA chat frontend for the **AgentVerse** series. The same UI works
across every episode (CrewAI, LangGraph, Google ADK, etc.) — only the backend
implementation changes.

## What it does

- WhatsApp-style chat UI (vanilla JS, no framework)
- Auto-detects your city via browser geolocation, falls back to IP geolocation
- Installable PWA (manifest + service worker)
- Polls the backend on a timer (default 30 min) for fresh weather + air-quality
- Fires a browser notification when AQI is unhealthy (`poor`, `very_poor`, or
  `extremely_poor`) — even when the tab is in the background
- Settings dialog for backend URL, preferred city, polling interval, notifications

## API contract (stable)

The frontend expects any AgentVerse backend to expose this endpoint:

**`POST /api/run`** with `{ "city": "<name>" }`

returns:

```json
{
  "city": "Chennai",
  "coords": { "lat": 13.087, "lon": 80.278, "country": "India" },
  "weather": {
    "temp_c": 29.9, "feels_like_c": 35.7, "humidity_pct": 81,
    "wind_kmh": 12.9, "precip_mm": 0.0
  },
  "pollution": {
    "european_aqi": 30, "pm2_5": 14.1, "pm10": 18.0,
    "no2": 10.5, "o3": 76.0, "co": 323.0
  },
  "aqi_level": "fair",
  "meme": "Dei thambi…"
}
```

`aqi_level` ∈ `good | fair | moderate | poor | very_poor | extremely_poor | unknown`.
Notification trigger: anything in `{poor, very_poor, extremely_poor}`.

## Run it

Static files only — serve from any HTTP server:

```bash
# Python (any version)
cd agentverse-frontend
python -m http.server 5500
# then open http://localhost:5500
```

Then start an AgentVerse backend (e.g. for this episode, from the
`social_impact_crew/` folder: `run_api` → http://localhost:8000).

Click the ⚙ icon in the header to point the frontend at a different backend URL.

## Files

| File | Purpose |
|---|---|
| `index.html` | Markup (header, chat area, composer, settings dialog) |
| `style.css` | WhatsApp-inspired styling |
| `app.js` | Boot, location resolution, /api/run calls, chat rendering |
| `settings.js` | localStorage settings + settings dialog |
| `notifications.js` | Notification permission + AQI-driven alerts |
| `sw.js` | Service worker (app-shell cache + periodic sync + notifications) |
| `manifest.json` | PWA manifest |
| `icon.svg` | App icon (inline SVG) |

## Why a separate repo/folder?

Reusability across the AgentVerse series. Every episode (CrewAI, LangGraph,
Google ADK, AutoGen, …) ships its own backend with the **same** `POST /api/run`
contract. Swap the backend, keep the frontend.
