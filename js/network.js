// Online presence, PvP matchmaking/sync, AI fallback, and live chat client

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

export function createNetworkClient({ onOnlineUpdate, onMatchedRoom, onChatMessages }) {
  const playerId = getTabPlayerId();
  let profile = { username: 'Commander', level: 1, fighter: null };
  let status = 'lobby'; // 'lobby' | 'waiting' | 'in_game'
  let presenceTimer = null;
  let chatTimer = null;
  let syncTimer = null;
  let activeRoom = null;
  let guestActionQueue = [];
  let lastChatCount = 0;
  let backendAvailable = true;

  function disableStaticHostPolling() {
    backendAvailable = false;
    clearInterval(presenceTimer);
    clearInterval(chatTimer);
    presenceTimer = null;
    chatTimer = null;
  }

  async function postJson(url, payload) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function pollPresence() {
    if (!backendAvailable) return;
    try {
      const data = await postJson('./api/presence', {
        playerId,
        username: profile.username,
        fighter: profile.fighter,
        level: profile.level,
        status
      });
      onOnlineUpdate?.(data.onlinePlayers || []);

      if (data.matchedRoom && status !== 'in_game') {
        activeRoom = data.matchedRoom;
        status = 'in_game';
        onMatchedRoom?.(data.matchedRoom);
      }
    } catch (err) {
      if (err && (err.status === 404 || err.status === 405)) {
        disableStaticHostPolling();
      }
      onOnlineUpdate?.([]);
    }
  }

  async function pollChat() {
    if (!backendAvailable) return;
    try {
      const res = await fetch('./api/chat');
      if (res.status === 404 || res.status === 405) {
        disableStaticHostPolling();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      const msgs = data.messages || [];
      if (msgs.length !== lastChatCount) {
        const hasNew = msgs.length > lastChatCount && lastChatCount > 0;
        lastChatCount = msgs.length;
        onChatMessages?.(msgs, hasNew);
      }
    } catch {
      // Offline: ignore chat poll errors
    }
  }

  async function sendChatMessage(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    try {
      const data = await postJson('./api/chat', {
        playerId,
        username: profile.username,
        text: clean
      });
      const msgs = data.messages || [];
      lastChatCount = msgs.length;
      onChatMessages?.(msgs, false);
      return true;
    } catch {
      return false;
    }
  }

  async function findMatchOrAI(targetPlayerId = null) {
    if (!backendAvailable) return { mode: 'ai' };
    try {
      const data = await postJson('./api/match/find', {
        playerId,
        username: profile.username,
        fighter: profile.fighter,
        level: profile.level,
        targetPlayerId
      });

      if (data.matched) {
        activeRoom = {
          roomId: data.roomId,
          role: data.role,
          opponentName: data.opponentName,
          opponentFighter: data.opponentFighter
        };
        status = 'in_game';
        return { mode: 'pvp', ...activeRoom };
      }

      if (data.anyOtherOnline) {
        status = 'waiting';
        // Brief window for an online player to pair; otherwise fall back to AI
        const deadline = Date.now() + 2600;
        while (Date.now() < deadline && status === 'waiting') {
          await new Promise((r) => setTimeout(r, 450));
          try {
            const p = await postJson('./api/presence', {
              playerId,
              username: profile.username,
              fighter: profile.fighter,
              level: profile.level,
              status
            });
            if (p.matchedRoom) {
              activeRoom = p.matchedRoom;
              status = 'in_game';
              return { mode: 'pvp', ...activeRoom };
            }
          } catch {
            break;
          }
        }
      }

      // No online opponent joined: play vs AI
      await leaveRoom();
      return { mode: 'ai' };
    } catch {
      return { mode: 'ai' };
    }
  }

  function startPvpSync(room, game, onDisconnectFallback) {
    stopPvpSync();
    activeRoom = room;
    status = 'in_game';
    guestActionQueue = [];
    let missCount = 0;

    syncTimer = setInterval(async () => {
      if (!activeRoom) return;
      try {
        if (activeRoom.role === 'host') {
          const res = await postJson('./api/match/host-sync', {
            roomId: activeRoom.roomId,
            state: game.exportHostState()
          });
          if (Array.isArray(res.actions)) {
            for (const act of res.actions) {
              game.applyRemoteAction(act);
            }
          }
          if (res.opponentOnline === false) {
            missCount += 1;
            if (missCount >= 6) {
              stopPvpSync();
              onDisconnectFallback?.();
            }
          } else {
            missCount = 0;
          }
        } else {
          const batch = guestActionQueue.splice(0, guestActionQueue.length);
          const res = await postJson('./api/match/guest-sync', {
            roomId: activeRoom.roomId,
            actions: batch
          });
          if (res.state) {
            game.importGuestState(res.state);
          }
          if (res.opponentOnline === false) {
            missCount += 1;
            if (missCount >= 6) {
              stopPvpSync();
              onDisconnectFallback?.();
            }
          } else {
            missCount = 0;
          }
        }
      } catch {
        // Retry next tick
      }
    }, 220);
  }

  function queueGuestAction(action) {
    guestActionQueue.push(action);
  }

  function stopPvpSync() {
    clearInterval(syncTimer);
    syncTimer = null;
  }

  async function leaveRoom() {
    stopPvpSync();
    activeRoom = null;
    status = 'lobby';
    guestActionQueue = [];
    try {
      await postJson('./api/match/leave', { playerId });
    } catch {
      // ignore
    }
  }

  function setIdentity({ username, fighter, level }) {
    profile = {
      username: username || 'Commander',
      fighter: fighter || null,
      level: level || 1
    };
    pollPresence();
  }

  function startPolling() {
    if (presenceTimer) return;
    pollPresence();
    pollChat();
    presenceTimer = setInterval(pollPresence, 2000);
    chatTimer = setInterval(pollChat, 2000);
  }

  return {
    playerId,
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
