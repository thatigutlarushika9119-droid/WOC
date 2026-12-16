# WOC — War of Colors

Mobile-first web app and installable Progressive Web App (PWA).

## Structure

- `index.html` — App shell and PWA metadata
- `manifest.webmanifest` — Installable app manifest (`standalone` mode, icons, theme colors)
- `sw.js` — Service worker for offline caching and app shell updates
- `css/styles.css` — Mobile-first layout with safe-area support
- `js/pwa.js` — Service worker registration and Chrome install prompt handling
- `js/app.js` — Game entry point
- `icons/` — App icons (`192x192`, `512x512`, `maskable`, and SVG)
- `serve.ps1` — Zero-dependency local HTTP server for Windows PowerShell

## Local Preview (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File .\serve.ps1
```

Then open `http://localhost:8080/` in Chrome.

## Installing on Android Chrome

Service workers and PWA installation require either `https://` (when deployed, e.g., GitHub Pages, Netlify, Cloudflare Pages, or Vercel) or `http://localhost`. Once hosted over HTTPS, open the URL in Chrome on Android and tap **Install App** (or Chrome menu → **Add to Home screen** / **Install app**).
