// Cloudflare Worker for the WOC online backend, served at b-a.in/clrs.
//   GET /clrs/ws       WebSocket -> the singleton Durable Object ClrsHub (all players meet there)
//   GET /clrs/healthz  {"ok":true,...}
// The game itself stays on GitHub Pages; only these two endpoints live here.
import { createHub } from "./hub.js";

const PREFIX = "/clrs";
// Bump when the client<->server messages change: a running Durable Object keeps its old code
// while players are connected, so a new protocol gets a fresh hub instance by name.
export const PROTOCOL = 2;

// Pages the game may be played from. Anything else is refused (another site cannot reuse the
// backend). Localhost is allowed for her local preview (serve.ps1, any port).
export function originAllowed(origin) {
  if (!origin) return true; // native clients and probes send no Origin
  try {
    const u = new URL(origin);
    if (u.protocol === "https:" && u.hostname === "thatigutlarushika9119-droid.github.io") return true;
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return true;
    return false;
  } catch {
    return false;
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" },
  });
}

function withVersion(res, env) {
  const id = env?.CF_VERSION_METADATA?.id;
  if (!id || res.status === 101 || res.webSocket) return res;
  const out = new Response(res.body, res);
  out.headers.set("x-worker-version", id);
  return out;
}

async function handle(request, env) {
  const url = new URL(request.url);
  let path = url.pathname;
  if (path === PREFIX || path.startsWith(PREFIX + "/")) path = path.slice(PREFIX.length) || "/";
  const hub = () => env.CLRS_HUB.get(env.CLRS_HUB.idFromName(`main-v${PROTOCOL}`));

  if (path === "/ws") {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return json({ error: "websocket_required" }, 426);
    if (!originAllowed(request.headers.get("origin"))) return json({ error: "origin_not_allowed" }, 403);
    return hub().fetch(request);
  }
  if (path === "/healthz") {
    try {
      const r = await hub().fetch(new Request("https://hub/stats"));
      return json({ ok: true, ...(await r.json()) });
    } catch (err) {
      return json({ ok: false, error: String(err?.message ?? err) }, 503);
    }
  }
  if (path === "/" || path === "") {
    // A plain answer (not a redirect) so the deploy check can read this Worker's version.
    return json({ service: "WOC online backend", game: "https://thatigutlarushika9119-droid.github.io/WOC/", ws: "/clrs/ws" });
  }
  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    return withVersion(await handle(request, env), env);
  },
};

export class ClrsHub {
  constructor(state, env) {
    this.state = state;
    this.startedMs = Date.now();
    this.hub = createHub({
      log: (evt, data) => console.log(JSON.stringify({ evt, ...(typeof data === "object" ? data : { data }) })),
    });
    this.timer = null;
  }

  ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.hub.tick();
      } catch (err) {
        console.log(JSON.stringify({ evt: "tick_error", err: String(err?.message ?? err) }));
      }
      if (this.hub.stats().players === 0) {
        clearInterval(this.timer);
        this.timer = null;
      }
    }, 1000);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/stats") {
      return Response.json({ ...this.hub.stats(), uptimeS: Math.round((Date.now() - this.startedMs) / 1000) });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const hub = this.hub;
    hub.attach(server);
    server.addEventListener("message", (e) => {
      try {
        hub.message(server, typeof e.data === "string" ? e.data : "");
      } catch (err) {
        console.log(JSON.stringify({ evt: "message_error", err: String(err?.message ?? err) }));
      }
    });
    const gone = () => {
      try {
        hub.detach(server);
      } catch {}
    };
    server.addEventListener("close", gone);
    server.addEventListener("error", gone);
    this.ensureTimer();
    return new Response(null, { status: 101, webSocket: client });
  }
}
