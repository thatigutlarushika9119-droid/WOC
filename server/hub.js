// WOC online hub: presence, matchmaking (quick + challenge), host<->guest relay, chat.
// Transport-independent: the Cloudflare Durable Object (server/worker.js) and the Node tests
// drive it through attach / message / detach / tick. It keeps the same meaning as the old
// serve.ps1 HTTP API, but pushes everything over one WebSocket per tab.
//
// Client -> server                         Server -> client
//   {t:"hello", playerId, username,          {t:"welcome", playerId, room|null}
//    fighter, level, status}                 {t:"online", players:[{playerId,username,level,status,fighter}]}
//   {t:"identity", username, fighter, level} {t:"chat", messages:[...]}           (full list, newest last)
//   {t:"status", status}                     {t:"find", matched:false, anyOtherOnline}
//   {t:"find", targetPlayerId?}              {t:"matched", roomId, role, opponentName, opponentFighter}
//   {t:"leave"}                              {t:"state", state}                   (to the guest)
//   {t:"state", state}       (host only)     {t:"actions", actions:[...]}         (to the host)
//   {t:"actions", actions}   (guest only)    {t:"opponent", online:bool}
//   {t:"chat", text}                         {t:"opponent_left"}                  (gone past the grace)
//   {t:"ping", c}                            {t:"pong", c}
//                                            {t:"error", reason}

export const LIMITS = {
  maxMessageBytes: 256 * 1024, // a full host state is ~10-60 KB
  maxPlayers: 500,
  chatKeep: 50,
  chatMaxLen: 240,
  chatPerMinute: 12,
  nameMaxLen: 24,
  graceMs: 12000, // same as the old opponentOnline window: offline longer = opponent left
  roomIdleMs: 60000,
  maxActionsPerMsg: 50,
};

const STATUSES = new Set(["lobby", "waiting", "in_game"]);

function cleanName(v) {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, LIMITS.nameMaxLen);
  return s || "Commander";
}

function cleanFighter(f) {
  if (!f || typeof f !== "object") return null;
  const out = {};
  for (const k of ["kind", "emoji", "src", "id", "name", "color"]) {
    if (typeof f[k] === "string" && f[k].length <= 200) out[k] = f[k];
  }
  return Object.keys(out).length ? out : null;
}

function cleanId(v) {
  const s = String(v ?? "");
  return /^[A-Za-z0-9_-]{3,40}$/.test(s) ? s : null;
}

function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

export function createHub({ now = () => Date.now(), log = () => {} } = {}) {
  /** playerId -> { playerId, username, fighter, level, status, roomId, conn|null, offlineSince } */
  const players = new Map();
  /** conn -> playerId */
  const connPlayer = new Map();
  /** roomId -> { roomId, hostId, guestId, lastState, lastActivity } */
  const rooms = new Map();
  const chat = [];
  let nextChatId = 1;
  let nextRoom = 1;
  const chatTimes = new Map(); // playerId -> [ms]

  function send(conn, msg) {
    if (!conn) return;
    try {
      conn.send(JSON.stringify(msg));
    } catch (err) {
      log("send_failed", String(err?.message ?? err));
    }
  }

  function publicPlayer(p) {
    return { playerId: p.playerId, username: p.username, level: p.level, status: p.status, fighter: p.fighter };
  }

  function onlineList() {
    const out = [];
    for (const p of players.values()) if (p.conn) out.push(publicPlayer(p));
    return out;
  }

  function broadcastOnline() {
    const all = onlineList();
    for (const p of players.values()) {
      if (!p.conn) continue;
      send(p.conn, { t: "online", players: all.filter((o) => o.playerId !== p.playerId) });
    }
  }

  function roomView(room, playerId) {
    const isHost = room.hostId === playerId;
    const opp = players.get(isHost ? room.guestId : room.hostId);
    return {
      roomId: room.roomId,
      role: isHost ? "host" : "guest",
      opponentName: opp?.username ?? "Player",
      opponentFighter: opp?.fighter ?? null,
    };
  }

  function opponentOf(room, playerId) {
    return players.get(room.hostId === playerId ? room.guestId : room.hostId) || null;
  }

  function closeRoom(room, { notify = true } = {}) {
    rooms.delete(room.roomId);
    for (const id of [room.hostId, room.guestId]) {
      const p = players.get(id);
      if (!p || p.roomId !== room.roomId) continue;
      p.roomId = null;
      if (p.status === "in_game") p.status = "lobby";
      if (notify && p.conn) send(p.conn, { t: "opponent_left" });
    }
  }

  function leaveRoom(p) {
    const room = p.roomId ? rooms.get(p.roomId) : null;
    p.roomId = null;
    p.status = "lobby";
    if (!room) return;
    rooms.delete(room.roomId);
    const opp = opponentOf(room, p.playerId);
    if (opp && opp.roomId === room.roomId) {
      opp.roomId = null;
      opp.status = "lobby";
      if (opp.conn) send(opp.conn, { t: "opponent_left" });
    }
  }

  function makeRoom(host, guest) {
    const room = { roomId: `room_${nextRoom++}`, hostId: host.playerId, guestId: guest.playerId, lastState: null, lastActivity: now() };
    rooms.set(room.roomId, room);
    for (const p of [host, guest]) {
      if (p.roomId && p.roomId !== room.roomId) leaveRoom(p);
      p.roomId = room.roomId;
      p.status = "in_game";
    }
    for (const p of [host, guest]) send(p.conn, { t: "matched", ...roomView(room, p.playerId) });
    log("match_start", { roomId: room.roomId });
    return room;
  }

  function handleFind(p, msg) {
    if (p.roomId) leaveRoom(p);
    const targetId = cleanId(msg.targetPlayerId);
    let partner = null;
    for (const c of players.values()) {
      if (c.playerId === p.playerId || !c.conn || c.roomId) continue;
      if (targetId) {
        if (c.playerId === targetId && (c.status === "waiting" || c.status === "lobby")) {
          partner = c;
          break;
        }
      } else if (c.status === "waiting") {
        partner = c;
        break;
      }
    }
    if (partner) {
      // Same roles as before: the one already waiting (or challenged) hosts the simulation.
      makeRoom(partner, p);
    } else {
      p.status = "waiting";
      const anyOtherOnline = onlineList().some((o) => o.playerId !== p.playerId);
      send(p.conn, { t: "find", matched: false, anyOtherOnline });
    }
    broadcastOnline();
  }

  function handleChat(p, msg) {
    const text = String(msg.text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, LIMITS.chatMaxLen);
    if (!text) return;
    const t = now();
    const times = (chatTimes.get(p.playerId) || []).filter((x) => t - x < 60000);
    if (times.length >= LIMITS.chatPerMinute) {
      send(p.conn, { t: "error", reason: "chat_rate_limited" });
      return;
    }
    times.push(t);
    chatTimes.set(p.playerId, times);
    chat.push({ id: nextChatId++, username: p.username, text, at: t, time: hhmm(t) });
    while (chat.length > LIMITS.chatKeep) chat.shift();
    for (const o of players.values()) if (o.conn) send(o.conn, { t: "chat", messages: chat });
  }

  /** A new socket. Nothing is known until its hello. */
  function attach(conn) {
    connPlayer.set(conn, null);
  }

  function message(conn, raw) {
    if (!connPlayer.has(conn)) return;
    if (typeof raw !== "string" || raw.length > LIMITS.maxMessageBytes) {
      send(conn, { t: "error", reason: "too_large" });
      return;
    }
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      send(conn, { t: "error", reason: "bad_json" });
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;

    if (msg.t === "ping") {
      send(conn, { t: "pong", c: msg.c ?? null });
      return;
    }

    let pid = connPlayer.get(conn);
    if (msg.t === "hello") {
      const id = cleanId(msg.playerId);
      if (!id) {
        send(conn, { t: "error", reason: "bad_player_id" });
        return;
      }
      let p = players.get(id);
      if (!p) {
        if (players.size >= LIMITS.maxPlayers) {
          send(conn, { t: "error", reason: "server_full" });
          return;
        }
        p = { playerId: id, username: "Commander", fighter: null, level: 1, status: "lobby", roomId: null, conn: null, offlineSince: 0 };
        players.set(id, p);
      }
      if (p.conn && p.conn !== conn) {
        // The same tab id reconnected (old socket not closed yet): the new socket wins.
        connPlayer.delete(p.conn);
        try {
          p.conn.close(4001, "replaced");
        } catch {}
      }
      p.conn = conn;
      p.offlineSince = 0;
      p.username = cleanName(msg.username);
      p.fighter = cleanFighter(msg.fighter);
      p.level = Math.max(1, Math.min(999, Math.trunc(Number(msg.level) || 1)));
      connPlayer.set(conn, id);
      const room = p.roomId ? rooms.get(p.roomId) : null;
      if (!room) {
        p.roomId = null;
        if (STATUSES.has(msg.status) && msg.status !== "in_game") p.status = msg.status;
        else p.status = "lobby";
      }
      send(conn, { t: "welcome", playerId: id, room: room ? roomView(room, id) : null });
      send(conn, { t: "chat", messages: chat });
      if (room) {
        const opp = opponentOf(room, id);
        send(conn, { t: "opponent", online: Boolean(opp?.conn) });
        if (opp?.conn) send(opp.conn, { t: "opponent", online: true });
        if (room.guestId === id && room.lastState) send(conn, { t: "state", state: room.lastState });
      }
      broadcastOnline();
      return;
    }

    const p = pid ? players.get(pid) : null;
    if (!p || p.conn !== conn) {
      send(conn, { t: "error", reason: "hello_first" });
      return;
    }

    switch (msg.t) {
      case "identity":
        p.username = cleanName(msg.username);
        p.fighter = cleanFighter(msg.fighter);
        p.level = Math.max(1, Math.min(999, Math.trunc(Number(msg.level) || 1)));
        broadcastOnline();
        return;
      case "status":
        if (!p.roomId && STATUSES.has(msg.status) && msg.status !== "in_game") {
          p.status = msg.status;
          broadcastOnline();
        }
        return;
      case "find":
        handleFind(p, msg);
        return;
      case "leave":
        leaveRoom(p);
        broadcastOnline();
        return;
      case "state": {
        const room = p.roomId ? rooms.get(p.roomId) : null;
        if (!room || room.hostId !== p.playerId || !msg.state || typeof msg.state !== "object") return;
        room.lastState = msg.state;
        room.lastActivity = now();
        const guest = players.get(room.guestId);
        if (guest?.conn) send(guest.conn, { t: "state", state: msg.state });
        return;
      }
      case "actions": {
        const room = p.roomId ? rooms.get(p.roomId) : null;
        if (!room || room.guestId !== p.playerId || !Array.isArray(msg.actions)) return;
        const actions = msg.actions.filter((a) => a && typeof a === "object" && typeof a.type === "string").slice(0, LIMITS.maxActionsPerMsg);
        if (!actions.length) return;
        room.lastActivity = now();
        const host = players.get(room.hostId);
        if (host?.conn) send(host.conn, { t: "actions", actions });
        return;
      }
      case "chat":
        handleChat(p, msg);
        return;
      default:
        send(conn, { t: "error", reason: "unknown_type" });
    }
  }

  function detach(conn) {
    const pid = connPlayer.get(conn);
    connPlayer.delete(conn);
    const p = pid ? players.get(pid) : null;
    if (!p || p.conn !== conn) return;
    p.conn = null;
    p.offlineSince = now();
    const room = p.roomId ? rooms.get(p.roomId) : null;
    if (room) {
      const opp = opponentOf(room, p.playerId);
      if (opp?.conn) send(opp.conn, { t: "opponent", online: false });
    } else if (p.status === "waiting") {
      p.status = "lobby";
    }
    broadcastOnline();
  }

  /** Call about once a second: ends rooms whose player stayed away past the grace. */
  function tick() {
    const t = now();
    let changed = false;
    for (const room of [...rooms.values()]) {
      const host = players.get(room.hostId);
      const guest = players.get(room.guestId);
      const hostGone = !host || (!host.conn && t - host.offlineSince > LIMITS.graceMs);
      const guestGone = !guest || (!guest.conn && t - guest.offlineSince > LIMITS.graceMs);
      const idle = t - room.lastActivity > LIMITS.roomIdleMs;
      if (hostGone || guestGone || idle) {
        closeRoom(room);
        changed = true;
      }
    }
    for (const p of [...players.values()]) {
      if (!p.conn && !p.roomId && t - p.offlineSince > LIMITS.graceMs) {
        players.delete(p.playerId);
        chatTimes.delete(p.playerId);
      }
    }
    if (changed) broadcastOnline();
  }

  function stats() {
    let sockets = 0;
    for (const p of players.values()) if (p.conn) sockets++;
    return { players: players.size, sockets, rooms: rooms.size, chat: chat.length };
  }

  return { attach, message, detach, tick, stats };
}
