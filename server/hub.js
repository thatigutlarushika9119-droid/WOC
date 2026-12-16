// WOC online hub: presence, matchmaking (quick search + challenge invites), host<->guest relay,
// chat. Transport-independent: the Cloudflare Durable Object (server/worker.js) and the Node tests
// drive it through attach / message / detach / tick.
//
// Player status (shown to others): "lobby" (free) | "waiting" (searching for a quick match) |
// "in_game" (PvP battle) | "in_ai" (playing the AI). Only free or searching players can be
// matched or challenged; a battle is never interrupted.
//
// Client -> server                          Server -> client
//   {t:"hello", playerId, username,           {t:"welcome", playerId, room|null}
//    fighter, level, status}                  {t:"online", players:[{playerId,username,level,status,fighter}]}
//   {t:"identity", username, fighter, level}  {t:"chat", messages:[...]}            (last 50, newest last)
//   {t:"status", status:"lobby"|"in_ai"}      {t:"searching", others}                (quick search started)
//   {t:"find"}               quick search     {t:"matched", roomId, role, opponentName, opponentFighter}
//   {t:"cancel"}             stop search /    {t:"cancelled"}
//                            withdraw invite  {t:"invite_sent", to, name}
//   {t:"challenge", targetPlayerId}           {t:"challenge_failed", reason, name}   busy|offline|declined|
//   {t:"respond", fromId, accept}                                                     no_answer|self|unknown
//   {t:"leave"}              end PvP room     {t:"invite", from:{playerId,username,level,fighter}}
//   {t:"state", state}       (host only)      {t:"invite_cancelled", fromId, reason}
//   {t:"actions", actions}   (guest only)     {t:"invite_gone", fromId}              (accepted too late)
//   {t:"chat", text}                          {t:"state", state} / {t:"actions", actions}
//   {t:"ping", c}                             {t:"opponent", online} / {t:"opponent_left"}
//                                             {t:"pong", c} / {t:"error", reason}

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
  inviteMs: 20000, // an unanswered challenge expires
};

const SETTABLE = new Set(["lobby", "in_ai"]);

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
  /** playerId -> { playerId, username, fighter, level, status, roomId, conn|null, offlineSince, searchSince } */
  const players = new Map();
  /** conn -> playerId|null */
  const connPlayer = new Map();
  /** roomId -> { roomId, hostId, guestId, lastState, lastActivity } */
  const rooms = new Map();
  /** challengerId -> { targetId, at } (one outgoing challenge per player) */
  const invites = new Map();
  const chat = [];
  let nextChatId = 1;
  let nextRoom = 1;
  const chatTimes = new Map();

  function send(conn, msg) {
    if (!conn) return;
    try {
      conn.send(JSON.stringify(msg));
    } catch (err) {
      log("send_failed", String(err?.message ?? err));
    }
  }
  const tell = (p, msg) => p?.conn && send(p.conn, msg);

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
      if (p.conn) send(p.conn, { t: "online", players: all.filter((o) => o.playerId !== p.playerId) });
    }
  }

  /** Can be matched or challenged right now. */
  const isFree = (p) => Boolean(p && p.conn && !p.roomId && (p.status === "lobby" || p.status === "waiting"));

  function roomView(room, playerId) {
    const isHost = room.hostId === playerId;
    const opp = players.get(isHost ? room.guestId : room.hostId);
    return { roomId: room.roomId, role: isHost ? "host" : "guest", opponentName: opp?.username ?? "Player", opponentFighter: opp?.fighter ?? null };
  }

  const opponentOf = (room, id) => players.get(room.hostId === id ? room.guestId : room.hostId) || null;

  // ---- invites ------------------------------------------------------------------------------

  /** Withdraw p's outgoing challenge (the target's prompt closes). */
  function dropOutgoing(p, reason) {
    const inv = invites.get(p.playerId);
    if (!inv) return;
    invites.delete(p.playerId);
    tell(players.get(inv.targetId), { t: "invite_cancelled", fromId: p.playerId, reason });
  }

  /** Refuse every challenge waiting on p (their senders are told why). */
  function dropIncoming(p, reason) {
    for (const [fromId, inv] of [...invites]) {
      if (inv.targetId !== p.playerId) continue;
      invites.delete(fromId);
      const from = players.get(fromId);
      tell(from, { t: "challenge_failed", reason, name: p.username });
    }
  }

  /** p is no longer available for matchmaking (battle, AI, offline): settle all their invites. */
  function settleInvites(p, reason) {
    dropOutgoing(p, reason);
    dropIncoming(p, reason);
  }

  // ---- rooms --------------------------------------------------------------------------------

  function makeRoom(host, guest) {
    settleInvites(host, "busy");
    settleInvites(guest, "busy");
    const room = { roomId: `room_${nextRoom++}`, hostId: host.playerId, guestId: guest.playerId, lastState: null, lastActivity: now() };
    rooms.set(room.roomId, room);
    for (const p of [host, guest]) {
      p.roomId = room.roomId;
      p.status = "in_game";
      p.searchSince = 0;
    }
    for (const p of [host, guest]) tell(p, { t: "matched", ...roomView(room, p.playerId) });
    log("match_start", { roomId: room.roomId });
    broadcastOnline();
    return room;
  }

  /** End a room. The player who left goes to `leaverStatus`; the other is told opponent_left and
   * keeps playing (their game hands the side to the AI), so they are shown as "in_ai". */
  function endRoom(room, leaverId = null) {
    rooms.delete(room.roomId);
    for (const id of [room.hostId, room.guestId]) {
      const p = players.get(id);
      if (!p || p.roomId !== room.roomId) continue;
      p.roomId = null;
      if (id === leaverId) {
        p.status = "lobby";
      } else {
        p.status = p.conn ? "in_ai" : "lobby";
        tell(p, { t: "opponent_left" });
      }
    }
  }

  // ---- matchmaking --------------------------------------------------------------------------

  function handleFind(p) {
    if (p.roomId) endRoom(rooms.get(p.roomId), p.playerId);
    dropOutgoing(p, "withdrawn");
    let partner = null;
    for (const c of players.values()) {
      if (c === p || !isFree(c) || c.status !== "waiting") continue;
      if (!partner || c.searchSince < partner.searchSince) partner = c; // longest waiting first
    }
    if (partner) {
      makeRoom(partner, p); // the one already waiting hosts, as before
      return;
    }
    p.status = "waiting";
    p.searchSince = now();
    const others = onlineList().filter((o) => o.playerId !== p.playerId).length;
    tell(p, { t: "searching", others });
    broadcastOnline();
  }

  function handleCancel(p) {
    if (p.status === "waiting") {
      p.status = "lobby";
      p.searchSince = 0;
    }
    dropOutgoing(p, "withdrawn");
    tell(p, { t: "cancelled" });
    broadcastOnline();
  }

  function handleChallenge(p, msg) {
    const target = players.get(cleanId(msg.targetPlayerId) || "");
    const fail = (reason) => tell(p, { t: "challenge_failed", reason, name: target?.username ?? "Player" });
    if (!target) return fail("unknown");
    if (target === p) return fail("self");
    if (!target.conn) return fail("offline");
    if (!isFree(target)) return fail("busy");
    if (p.roomId) endRoom(rooms.get(p.roomId), p.playerId);
    // Both challenged each other: just start.
    const back = invites.get(target.playerId);
    if (back && back.targetId === p.playerId) {
      makeRoom(target, p);
      return;
    }
    dropOutgoing(p, "withdrawn");
    if (p.status === "waiting") {
      p.status = "lobby";
      p.searchSince = 0;
    }
    invites.set(p.playerId, { targetId: target.playerId, at: now() });
    tell(target, { t: "invite", from: publicPlayer(p) });
    tell(p, { t: "invite_sent", to: target.playerId, name: target.username });
    broadcastOnline();
  }

  function handleRespond(p, msg) {
    const fromId = cleanId(msg.fromId) || "";
    const inv = invites.get(fromId);
    const from = players.get(fromId);
    if (!inv || inv.targetId !== p.playerId || !from) {
      tell(p, { t: "invite_gone", fromId });
      return;
    }
    if (!msg.accept) {
      invites.delete(fromId);
      tell(from, { t: "challenge_failed", reason: "declined", name: p.username });
      return;
    }
    if (!from.conn || from.roomId || from.status === "in_ai") {
      invites.delete(fromId);
      tell(p, { t: "invite_gone", fromId });
      return;
    }
    if (p.roomId) endRoom(rooms.get(p.roomId), p.playerId);
    invites.delete(fromId);
    makeRoom(p, from); // the challenged player hosts, as before
  }

  function handleChat(p, msg) {
    const text = String(msg.text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, LIMITS.chatMaxLen);
    if (!text) return;
    const t = now();
    const times = (chatTimes.get(p.playerId) || []).filter((x) => t - x < 60000);
    if (times.length >= LIMITS.chatPerMinute) {
      tell(p, { t: "error", reason: "chat_rate_limited" });
      return;
    }
    times.push(t);
    chatTimes.set(p.playerId, times);
    chat.push({ id: nextChatId++, username: p.username, text, at: t, time: hhmm(t) });
    while (chat.length > LIMITS.chatKeep) chat.shift();
    for (const o of players.values()) if (o.conn) send(o.conn, { t: "chat", messages: chat });
  }

  // ---- transport ----------------------------------------------------------------------------

  function attach(conn) {
    connPlayer.set(conn, null);
  }

  function hello(conn, msg) {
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
      p = { playerId: id, username: "Commander", fighter: null, level: 1, status: "lobby", roomId: null, conn: null, offlineSince: 0, searchSince: 0 };
      players.set(id, p);
    }
    if (p.conn && p.conn !== conn) {
      // The same tab reconnected before its old socket closed: the new socket wins.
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
      p.status = SETTABLE.has(msg.status) ? msg.status : "lobby";
      p.searchSince = 0;
    }
    send(conn, { t: "welcome", playerId: id, room: room ? roomView(room, id) : null });
    send(conn, { t: "chat", messages: chat });
    if (room) {
      const opp = opponentOf(room, id);
      send(conn, { t: "opponent", online: Boolean(opp?.conn) });
      tell(opp, { t: "opponent", online: true });
      if (room.guestId === id && room.lastState) send(conn, { t: "state", state: room.lastState });
    }
    broadcastOnline();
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
    if (msg.t === "hello") {
      hello(conn, msg);
      return;
    }
    const pid = connPlayer.get(conn);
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
        if (p.roomId || !SETTABLE.has(msg.status)) return;
        if (msg.status === "in_ai") settleInvites(p, "busy");
        p.status = msg.status;
        p.searchSince = 0;
        broadcastOnline();
        return;
      case "find":
        handleFind(p);
        return;
      case "cancel":
        handleCancel(p);
        return;
      case "challenge":
        handleChallenge(p, msg);
        return;
      case "respond":
        handleRespond(p, msg);
        return;
      case "leave": {
        const room = p.roomId ? rooms.get(p.roomId) : null;
        if (room) endRoom(room, p.playerId);
        else if (p.status === "in_ai" || p.status === "waiting") p.status = "lobby";
        dropOutgoing(p, "withdrawn");
        broadcastOnline();
        return;
      }
      case "state": {
        const room = p.roomId ? rooms.get(p.roomId) : null;
        if (!room || room.hostId !== p.playerId || !msg.state || typeof msg.state !== "object") return;
        room.lastState = msg.state;
        room.lastActivity = now();
        tell(players.get(room.guestId), { t: "state", state: msg.state });
        return;
      }
      case "actions": {
        const room = p.roomId ? rooms.get(p.roomId) : null;
        if (!room || room.guestId !== p.playerId || !Array.isArray(msg.actions)) return;
        const actions = msg.actions.filter((a) => a && typeof a === "object" && typeof a.type === "string").slice(0, LIMITS.maxActionsPerMsg);
        if (!actions.length) return;
        room.lastActivity = now();
        tell(players.get(room.hostId), { t: "actions", actions });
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
    settleInvites(p, "offline");
    const room = p.roomId ? rooms.get(p.roomId) : null;
    if (room) {
      tell(opponentOf(room, p.playerId), { t: "opponent", online: false });
    } else {
      p.status = "lobby";
      p.searchSince = 0;
    }
    broadcastOnline();
  }

  /** About once a second: expire challenges and rooms whose player stayed away past the grace. */
  function tick() {
    const t = now();
    let changed = false;
    for (const [fromId, inv] of [...invites]) {
      if (t - inv.at <= LIMITS.inviteMs) continue;
      invites.delete(fromId);
      const from = players.get(fromId);
      const target = players.get(inv.targetId);
      tell(from, { t: "challenge_failed", reason: "no_answer", name: target?.username ?? "Player" });
      tell(target, { t: "invite_cancelled", fromId, reason: "expired" });
    }
    for (const room of [...rooms.values()]) {
      const host = players.get(room.hostId);
      const guest = players.get(room.guestId);
      const hostGone = !host || (!host.conn && t - host.offlineSince > LIMITS.graceMs);
      const guestGone = !guest || (!guest.conn && t - guest.offlineSince > LIMITS.graceMs);
      if (hostGone || guestGone) {
        endRoom(room, hostGone ? room.hostId : room.guestId);
        changed = true;
      } else if (t - room.lastActivity > LIMITS.roomIdleMs) {
        endRoom(room);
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
    return { players: players.size, sockets, rooms: rooms.size, invites: invites.size, chat: chat.length };
  }

  return { attach, message, detach, tick, stats };
}
