# WOC — War of Colors

Mobile-first web app and installable Progressive Web App (PWA).

## Structure

- `index.html` — App shell and PWA metadata
- `manifest.webmanifest` — Installable app manifest (`standalone` mode, icons, theme colors)
- `sw.js` — Service worker for offline caching and app shell updates
- `css/styles.css` — Mobile-first layout with safe-area support
- `js/pwa.js` — Service worker registration and Chrome install prompt handling
- `js/app.js` — Game entry point
- `js/network.js` — Online client: one WebSocket for presence, matchmaking, PvP sync and chat
- `server/` — Online backend (Cloudflare Worker + Durable Object) at `wss://b-a.in/clrs/ws`
- `test/` — Backend and network tests (`npm test`, Node 20+)
- `icons/` — App icons (`192x192`, `512x512`, `maskable`, and SVG)
- `serve.ps1` — Zero-dependency local HTTP server for Windows PowerShell

## Local Preview (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File .\serve.ps1
```

Then open `http://localhost:8080/` in Chrome.

## Installing on Android Chrome

Service workers and PWA installation require either `https://` (when deployed, e.g., GitHub Pages, Netlify, Cloudflare Pages, or Vercel) or `http://localhost`. Once hosted over HTTPS, open the URL in Chrome on Android and tap **Install App** (or Chrome menu → **Add to Home screen** / **Install app**).

## Online play

Online presence, quick match, challenges, live PvP and chat go through the backend in `server/`
(a Cloudflare Worker with one Durable Object, `wss://b-a.in/clrs/ws`). It works from GitHub Pages
and from `localhost`. If the backend can't be reached, the game falls back to playing the AI.

- **Start Battle** searches for up to 20 seconds and pairs you with whoever has waited longest
  (Play AI now / Cancel while it searches); nobody found means a battle against the AI.
- **Challenge** sends an invite: the other player gets Accept / Decline (20 s to answer).
  Players already in a battle — against a person or the AI — show as busy and can't be
  challenged or matched. If two players challenge each other, the match just starts.
- The player who was already waiting (or was challenged) hosts the match; the host's game sends
  its state 5 times a second and the guest's moves go straight to the host.
- A player who loses signal has 12 seconds to come back; after that the AI takes over.
- Chat keeps the last 50 messages, up to 240 characters each.
- Test a different backend with `?backend=ws://localhost:8787/clrs/ws` in the page URL.

`serve.ps1` still serves the game locally; its old `/api/*` endpoints are no longer used.
