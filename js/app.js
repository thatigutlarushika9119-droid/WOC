import { initPWA } from './pwa.js';
import { createGrassland } from './grassland.js';
import { createGame } from './game.js';
import { createUI } from './ui.js';
import { createNetworkClient } from './network.js';
import { runStartupFlow, recordMatchResult, getSavedProfile, getPlayerStats } from './onboarding.js';
import { getSavedFighter } from './fighters.js';
import { createMatchmakingUI, describeDecline } from './matchmaking-ui.js';

const WOC = {
  version: '0.9.0',
  profile: null,
  grassland: null,
  game: null,
  ui: null,
  network: null
};

function bootstrap() {
  initPWA({
    installBtn: document.getElementById('install-btn'),
    statusPill: document.getElementById('pwa-status')
  });

  const canvas = document.getElementById('grassland-canvas');
  if (!canvas) return;

  const grassland = createGrassland(canvas, { autoLoop: false });
  window.addEventListener('resize', () => grassland.resize());

  let ui = null;
  let startup = null;
  let net = null;
  let inBattle = false;        // a battle (PvP or AI) is on screen
  let matching = false;        // a search or challenge is running
  let lastOnline = [];
  const mm = createMatchmakingUI();

  const game = createGame({
    canvas,
    grassland,
    callbacks: {
      onStateUpdate: (snap) => ui?.update(snap),
      onOpenBuildMenu: () => ui?.openBuildMenu(),
      onOpenHomeMenu: (home) => ui?.openHomeMenu(home),
      onSelectUnit: (unit) => ui?.showMoveOptions(unit),
      onSendGuestAction: (action) => net?.queueGuestAction(action),
      onMatchEnd: (result) => {
        net?.stopPvpSync();
        const updatedStats = recordMatchResult(result.winner === 'p1');
        ui?.showMatchEnd({ ...result, updatedStats });
      },
      onBuildingComplete: (b) => {
        const names = {
          home: 'Home',
          alpaFactory: 'Home Food Factory',
          thetaFactory: 'Fast Food Factory',
          redFactory: 'Red Factory',
          blueFactory: 'Blue Factory',
          greenFactory: 'Green Factory'
        };
        ui?.showToast(`${names[b.typeId] || b.typeId} built!`);
      },
      onToast: (msg) => ui?.showToast(msg)
    }
  });

  function launchBattle({ profile, fighter, stats, match }) {
    WOC.profile = profile;
    inBattle = true;
    mm.hideWaiting();
    mm.hideInvite();
    startup?.hideHomePage();
    ui.setPlayerName(profile.username, fighter, stats);
    game.setFighter(fighter);
    game.reset();

    if (match && match.mode === 'pvp') {
      const mode = match.role === 'host' ? 'pvp_host' : 'pvp_guest';
      game.setNetworkMode(mode, match.opponentFighter);
      game.start();
      net.startPvpSync(match, game, () => {
        game.setNetworkMode('ai');
        net.setPlayingAI(true);
        if (!game.getSnapshot().matchEnded) ui.showToast('Opponent left — AI took over!');
      });
      ui.showToast(`Online PvP vs ${match.opponentName || 'Player'}!`);
    } else {
      game.setNetworkMode('ai');
      game.start();
      net.setPlayingAI(true);
      ui.showToast(`Battle vs AI started, ${profile.username}!`);
    }
  }

  net = createNetworkClient({
    onOnlineUpdate: (list) => {
      lastOnline = list;
      startup?.setOnlinePlayers(list);
    },
    onSearchUpdate: ({ others }) => mm.setSearchInfo(others),
    onInvite: (from) => {
      if (inBattle) {
        net.respondInvite(from.playerId, false);
        return;
      }
      mm.showInvite(from, {
        onAccept: (f) => net.respondInvite(f.playerId, true),
        onDecline: (f) => net.respondInvite(f.playerId, false)
      });
    },
    onInviteCancelled: (fromId, reason) => {
      const open = mm.currentInvite();
      mm.hideInvite(fromId);
      if (reason === 'gone' && open && open.playerId === fromId) ui?.showToast('That challenge has already ended.');
    },
    onMatchedRoom: (room) => {
      if (inBattle) {
        // Never interrupt a running battle (the server should not pair a busy player).
        net.leaveRoom();
        return;
      }
      const profile = getSavedProfile() || { username: 'Commander', dob: '' };
      const fighter = getSavedFighter();
      const stats = getPlayerStats();
      launchBattle({
        profile,
        fighter,
        stats,
        match: { mode: 'pvp', ...room }
      });
    },
    onChatMessages: (msgs, hasNew) => ui?.renderChatMessages(msgs, hasNew)
  });

  ui = createUI(game, {
    onReturnHome: async () => {
      inBattle = false;
      await net.leaveRoom();
      startup?.openHomePage();
    },
    onSendChat: (text) => net.sendChatMessage(text)
  });

  ui.update({
    ...game.getSnapshot(),
    alpa: game.getSnapshot().p1.alpa,
    theta: game.getSnapshot().p1.theta,
    alpaRate: 0,
    thetaRate: 0,
    totalWorkers: game.getSnapshot().p1.workers.length,
    soldiers: 0,
    counts: { home: 0, alpaFactory: 0, thetaFactory: 0, redFactory: 0, blueFactory: 0, greenFactory: 0 }
  });

  async function handleBattleRequest({ profile, fighter, stats, targetPlayerId = null }) {
    if (matching || inBattle) return;
    matching = true;
    net.setIdentity({ username: profile.username, fighter, level: stats.level });
    const name = lastOnline.find((p) => p.playerId === targetPlayerId)?.username || 'Player';
    if (targetPlayerId) {
      mm.showChallenging({ name, onCancel: () => net.cancelMatch(false) });
    } else {
      mm.showSearching({ onPlayAI: () => net.cancelMatch(true), onCancel: () => net.cancelMatch(false) });
    }
    let match;
    try {
      match = await net.findMatchOrAI(targetPlayerId, { name });
    } finally {
      matching = false;
      mm.hideWaiting();
    }
    if (match.mode === 'pvp' || match.mode === 'ai') {
      launchBattle({ profile, fighter, stats, match });
      return;
    }
    if (match.mode === 'declined') ui.showToast(describeDecline(match.reason, match.name));
    startup?.openHomePage();
  }

  startup = runStartupFlow({
    onUpdateIdentity: (ident) => net.setIdentity(ident),
    onStartBattle: (args) => handleBattleRequest(args),
    onChallengePlayer: (args) => handleBattleRequest(args),
    onOpenChat: () => ui.openChat()
  });

  net.startPolling();

  WOC.grassland = grassland;
  WOC.game = game;
  WOC.ui = ui;
  WOC.network = net;
  window.WOC = WOC;
}

bootstrap();
