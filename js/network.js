// Online presence, PvP matchmaking/sync, AI fallback, and live chat client.
// One WebSocket to the WOC backend (Cloudflare, server/worker.js) replaces the old HTTP polling,
// so online play works from GitHub Pages too. The functions the game calls are unchanged.

const DEFAULT_BACKEND = 'wss://b-a.in/clrs/ws';
const SEARCH_MS = 20000;         // quick search: wait this long for an opponent, then the AI
const CHALLENGE_MS = 25000;      // safety net; the server expires an unanswered challenge at 20 s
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

export function createNetworkClient({
  onOnlineUpdate, onMatchedRoom, onChatMessages, onInvite, onInviteCancelled, onSearchUpdate,
  WebSocketImpl, url, playerId: fixedId, searchMs = SEARCH_MS, challengeMs = CHALLENGE_MS
} = {}) {
  const WS = WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
  const wsUrl = url || backendUrl();
  const playerId = fixedId || getTabPlayerId();
  let profile = { username: 'Commander', level: 1, fighter: null };
  let status = 'lobby'; // 'lobby' | 'waiting' | 'in_game' | 'in_ai'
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
  let pendingMatch = null;     // { kind:'quick'|'challenge', resolve, timer } while findMatchOrAI waits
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
    const shown = status === 'in_ai' ? 'in_ai' : 'lobby';
    send({ t: 'hello', playerId, username: profile.username, fighter: profile.fighter, level: profile.level, status: shown });
    // A quick search survives a reconnect; a challenge does not (the server dropped it).
    if (pendingMatch?.kind === 'quick') send({ t: 'find' });
    else if (pendingMatch?.kind === 'challenge') finishMatch({ mode: 'declined', reason: 'offline', name: pendingMatch.name });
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

  function finishMatch(result) {
    if (!pendingMatch) return false;
    const { resolve, timer } = pendingMatch;
    pendingMatch = null;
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
        if (!finishMatch({ mode: 'pvp', ...room })) {
          // An invite we accepted from the lobby.
          onMatchedRoom?.(room);
        }
        return;
      }
      case 'searching':
        if (pendingMatch?.kind === 'quick') {
          status = 'waiting';
          onSearchUpdate?.({ others: msg.others || 0 });
        }
        return;
      case 'challenge_failed':
        if (pendingMatch?.kind === 'challenge') {
          status = 'lobby';
          finishMatch({ mode: 'declined', reason: msg.reason || 'declined', name: msg.name || pendingMatch.name });
        }
        return;
      case 'invite':
        if (msg.from && msg.from.playerId) onInvite?.(msg.from);
        return;
      case 'invite_cancelled':
      case 'invite_gone':
        onInviteCancelled?.(msg.fromId, msg.reason || (msg.t === 'invite_gone' ? 'gone' : 'cancelled'));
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
        status = 'in_ai'; // the server shows us as playing the AI now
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

  /**
   * Quick match (no target) or challenge a player. Resolves to one of:
   *   { mode:'pvp', roomId, role, opponentName, opponentFighter }
   *   { mode:'ai' }                       no backend, nobody joined within 20 s, or "Play AI now"
   *   { mode:'cancelled' }                the player pressed Cancel
   *   { mode:'declined', reason, name }   challenge refused: declined|busy|offline|no_answer|self|unknown
   */
  async function findMatchOrAI(targetPlayerId = null, { name = 'Player' } = {}) {
    if (pendingMatch) finishMatch({ mode: 'cancelled' });
    if (!(await waitConnected(CONNECT_WAIT_MS))) {
      return targetPlayerId ? { mode: 'declined', reason: 'offline_self', name } : { mode: 'ai' };
    }
    const kind = targetPlayerId ? 'challenge' : 'quick';
    const result = await new Promise((resolve) => {
      const ms = kind === 'quick' ? searchMs : challengeMs;
      pendingMatch = {
        kind,
        name,
        resolve,
        timer: setTimeout(() => finishMatch(kind === 'quick' ? { mode: 'ai' } : { mode: 'declined', reason: 'no_answer', name }), ms)
      };
      const ok = kind === 'quick' ? send({ t: 'find' }) : send({ t: 'challenge', targetPlayerId });
      if (!ok) finishMatch(kind === 'quick' ? { mode: 'ai' } : { mode: 'declined', reason: 'offline_self', name });
    });
    if (result.mode !== 'pvp') {
      send({ t: 'cancel' });
      status = 'lobby';
    }
    return result;
  }

  /** Stop a running search or challenge: `playAI` resolves it as { mode:'ai' }, else 'cancelled'. */
  function cancelMatch(playAI = false) {
    finishMatch(playAI ? { mode: 'ai' } : { mode: 'cancelled' });
  }

  /** Answer an invite. Accepting starts the match (onMatchedRoom, or a pending search resolves). */
  function respondInvite(fromId, accept) {
    send({ t: 'respond', fromId, accept: Boolean(accept) });
  }

  /** Tell others this player is busy with the AI (cannot be challenged) or back in the lobby. */
  function setPlayingAI(on) {
    if (activeRoom) return;
    status = on ? 'in_ai' : 'lobby';
    send({ t: 'status', status });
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
    if (pendingMatch) finishMatch({ mode: 'cancelled' });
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
    cancelMatch,
    respondInvite,
    setPlayingAI,
    startPvpSync,
    stopPvpSync,
    queueGuestAction,
    leaveRoom,
    sendChatMessage
  };
}
