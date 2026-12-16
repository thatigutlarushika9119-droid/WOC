import { createHub } from "../server/hub.js";

/** A hub with a controllable clock and in-process sockets. */
export function setup() {
  let t = 1_000_000;
  const hub = createHub({ now: () => t });
  const sockets = [];

  /** Server-side end of a socket, as the hub sees it. */
  function serverConn(client) {
    return {
      send(data) {
        client._deliver(data);
      },
      close(code, reason) {
        client._closedByServer(code, reason);
      },
    };
  }

  /** Browser-like WebSocket class wired straight to the hub. Opens on the next microtask. */
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.received = [];
      this.readyState = 0;
      this.conn = serverConn(this);
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        hub.attach(this.conn);
        this.onopen?.();
      });
    }
    send(data) {
      if (this.readyState !== 1) throw new Error("not open");
      try {
        this.sent.push(JSON.parse(data));
      } catch {
        this.sent.push(data);
      }
      hub.message(this.conn, data);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      hub.detach(this.conn);
      this.onclose?.({ code: 1000 });
    }
    _deliver(data) {
      const msg = JSON.parse(data);
      this.received.push(msg);
      this.onmessage?.({ data });
    }
    _closedByServer(code) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ code });
    }
  }

  /** A raw protocol client (no network.js) for hub tests. */
  function raw() {
    const ws = new FakeWS("x");
    return ws;
  }

  return {
    hub,
    FakeWS,
    sockets,
    raw,
    advance(ms) {
      t += ms;
      hub.tick();
    },
  };
}

export const flush = () => new Promise((r) => setTimeout(r, 0));
export const last = (ws, type) => [...ws.received].reverse().find((m) => m.t === type);
