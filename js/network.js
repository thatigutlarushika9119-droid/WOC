// Online presence, PvP matchmaking/sync, AI fallback, and live chat client.
// One WebSocket to the WOC backend (Cloudflare, server/worker.js) replaces the old HTTP polling,
// so online play works from GitHub Pages too. The functions the game calls are unchanged.

const DEFAULT_BACKEND = 'wss://b-a.in/clrs/ws';
const FIND_WAIT_MS = 2600;       // brief window for another online player to pair, then AI
const CONNECT_WAIT_MS = 3500;    // no backend within this -> play vs AI
const HOST_SYNC_MS = 200;        // host sends its state 5 times a second
const PING_MS = 15000;

export function backendUrl() {
  try {
    const q = new URLSearchParams(location.search).get('backend');
    if (q && /^wss?:\/\//.test(q)) return q;
    if (typeof window !== 'undefined' && window.WOC_BACKEND) return window.WOC_BACKEND;
  } catch {
    // no location (tests)
  }
  return DEFAULT_BACKEND;
}

function localTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getTabPlayerId() {
  try {
    let id = sessionStorage.getItem('woc_tab_player_id');
    if (!id) {
      id = `p_${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem('woc_tab_player_id', id);
    }
    return id;
  } catch {
    return `p_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function createNetworkClient({ onOnlineUpdate, onMatchedRoom, onChatMessages, WebSocketImpl, url, playerId: fixedId } = {}) {
  const WS = WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
  const wsUrl = url || backendUrl();
  const playerId = fixedId || getTabPlayerId();
  let profile = { username: 'Commander', level: 1, fighter: null };
  let status = 'lobby'; // 'lobby' | 'waiting' | 'in_game'
  let ws = null;
  let connected = false;
  let wanted = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let pingTimer = null;
  let syncTimer = null;
  let activeRoom = null;
  let activeGame = null;
  let onFallback = null;
  let lastChatId = 0;
  let pendingFind = null;      // { resolve, timer } while findMatchOrAI waits
  const connectWaiters = [];

  function send(msg) {
    if (!ws || !connected) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  function hello() {
    send({ t: 'hello', playerId, username: profile.username, fighter: profile.fighter, level: profile.level, status });
  }

  function connect() {
    if (!WS || ws) return;
    let sock;
    try {
      sock = new WS(wsUrl);
    } catch {
      scheduleReconnect();
      return;
    }
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      connected = true;
      reconnectAttempt = 0;
      hello();
      while (connectWaiters.length) connectWaiters.shift()(true);
      clearInterval(pingTimer);
      pingTimer = setInterval(() => send({ t: 'ping', c: Date.now() }), PING_MS);
    };
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      handle(msg);
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      connected = false;
      clearInterval(pingTimer);
      pingTimer = null;
      onOnlineUpdate?.([]);
      if (wanted) scheduleReconnect();
    };
    sock.onerror = () => {
      try {
        sock.close();
      } catch {
        // ignore
      }
    };
  }

  function scheduleReconnect() {
    if (reconnectTimer || !wanted) return;
    const delay = Math.min(10000, 500 * 2 ** reconnectAttempt) * (0.75 + Math.random() * 0.5);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function waitConnected(ms) {
    if (connected) return Promise.resolve(true);
    connect();
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        const i = connectWaiters.indexOf(done);
        if (i >= 0) connectWaiters.splice(i, 1);
        resolve(false);
      }, ms);
      function done(ok) {
        clearTimeout(t);
        resolve(ok);
      }
      connectWaiters.push(done);
    });
  }

  function roomFrom(msg) {
    return { roomId: msg.roomId, role: msg.role, opponentName: msg.opponentName, opponentFighter: msg.opponentFighter };
  }

  function finishFind(result) {
    if (!pendingFind) return false;
    const { resolve, timer } = pendingFind;
    pendingFind = null;
    clearTimeout(timer);
    resolve(result);
    return true;
  }

  function handle(msg) {
    switch (msg.t) {
      case 'welcome':
        if (msg.room && activeRoom && msg.room.roomId === activeRoom.roomId) {
          // Reconnected into the running match: keep syncing.
          activeRoom = { ...activeRoom, ...msg.room };
        } else if (!msg.room && activeRoom) {
          // The match ended while we were away.
          endPvp(true);
        } else if (msg.room && !activeRoom) {
          // A reload mid-match: this page has no game for that room, so free the opponent.
          send({ t: 'leave' });
        }
        return;
      case 'online':
        onOnlineUpdate?.(Array.isArray(msg.players) ? msg.players : []);
        return;
      case 'chat': {
        // Show each message in this phone's local time (the server stamps `at` in ms).
        const msgs = (Array.isArray(msg.messages) ? msg.messages : []).map((m) =>
          Number.isFinite(m.at) ? { ...m, time: localTime(m.at) } : m
        );
        const newest = msgs.length ? msgs[msgs.length - 1].id : 0;
        if (newest !== lastChatId) {
          const hasNew = newest > lastChatId && lastChatId > 0;
          lastChatId = newest;
          onChatMessages?.(msgs, hasNew);
        }
        return;
      }
      case 'matched': {
        const room = roomFrom(msg);
        activeRoom = room;
        status = 'in_game';
        if (!finishFind({ mode: 'pvp', ...room })) {
          // Challenged (or paired) while in the lobby.
          onMatchedRoom?.(room);
        }
        return;
      }
      case 'find':
        if (pendingFind && !msg.matched) {
          if (!msg.anyOtherOnline) {
            finishFind(null);
          } else {
            status = 'waiting';
            clearTimeout(pendingFind.timer);
            pendingFind.timer = setTimeout(() => finishFind(null), FIND_WAIT_MS);
          }
        }
        return;
      case 'state':
        if (activeRoom?.role === 'guest' && activeGame) activeGame.importGuestState(msg.state);
        return;
      case 'actions':
        if (activeRoom?.role === 'host' && activeGame && Array.isArray(msg.actions)) {
          for (const act of msg.actions) activeGame.applyRemoteAction(act);
        }
        return;
      case 'opponent_left':
        endPvp(true);
        return;
      default:
        // pong, opponent {online}, error: nothing to do
        return;
    }
  }

  function endPvp(fallback) {
    const cb = onFallback;
    stopPvpSync();
    activeRoom = null;
    activeGame = null;
    onFallback = null;
    status = 'lobby';
    if (fallback) cb?.();
  }

  async function sendChatMessage(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    return send({ t: 'chat', text: clean });
  }

  async function findMatchOrAI(targetPlayerId = null) {
    if (!(await waitConnected(CONNECT_WAIT_MS))) return { mode: 'ai' };
    if (pendingFind) finishFind(null);
    const result = await new Promise((resolve) => {
      pendingFind = { resolve, timer: setTimeout(() => finishFind(null), CONNECT_WAIT_MS) };
      status = 'waiting';
      if (!send({ t: 'find', targetPlayerId })) finishFind(null);
    });
    if (result && result.mode === 'pvp') return result;
    // No online opponent joined: play vs AI
    await leaveRoom();
    return { mode: 'ai' };
  }

  function startPvpSync(room, game, onDisconnectFallback) {
    stopPvpSync();
    activeRoom = room;
    activeGame = game;
    onFallback = onDisconnectFallback || null;
    status = 'in_game';
    if (room.role === 'host') {
      const push = () => {
        if (activeRoom && activeGame) send({ t: 'state', state: activeGame.exportHostState() });
      };
      push();
      syncTimer = setInterval(push, HOST_SYNC_MS);
    }
  }

  function queueGuestAction(action) {
    // Sent at once: the host applies it on its next frame.
    send({ t: 'actions', actions: [action] });
  }

  function stopPvpSync() {
    clearInterval(syncTimer);
    syncTimer = null;
  }

  async function leaveRoom() {
    stopPvpSync();
    activeRoom = null;
    activeGame = null;
    onFallback = null;
    status = 'lobby';
    send({ t: 'leave' });
  }

  function setIdentity({ username, fighter, level }) {
    profile = {
      username: username || 'Commander',
      fighter: fighter || null,
      level: level || 1
    };
    send({ t: 'identity', ...profile });
  }

  function startPolling() {
    // Kept for the old name: opens the live connection (presence + chat arrive by push).
    wanted = true;
    connect();
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    // A phone that slept: reconnect at once instead of waiting for the backoff.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && wanted && !ws) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        connect();
      }
    });
  }

  /** Close the connection for good (tests, or a page that no longer wants to be online). */
  function close() {
    wanted = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearInterval(pingTimer);
    pingTimer = null;
    stopPvpSync();
    if (pendingFind) finishFind(null);
    const sock = ws;
    ws = null;
    connected = false;
    try {
      sock?.close();
    } catch {
      // ignore
    }
  }

  return {
    playerId,
    close,
    setIdentity,
    startPolling,
    findMatchOrAI,
    startPvpSync,
    stopPvpSync,
    queueGuestAction,
    leaveRoom,
    sendChatMessage
  };
}
