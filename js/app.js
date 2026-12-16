import { initPWA } from './pwa.js';
import { createGrassland } from './grassland.js';
import { createGame } from './game.js';
import { createUI } from './ui.js';
import { createNetworkClient } from './network.js';
import { runStartupFlow, recordMatchResult, getSavedProfile, getPlayerStats } from './onboarding.js';
import { getSavedFighter } from './fighters.js';

const WOC = {
  version: '0.8.0',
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
        ui.showToast('Opponent left — AI took over!');
      });
      ui.showToast(`Online PvP vs ${match.opponentName || 'Player'}!`);
    } else {
      game.setNetworkMode('ai');
      game.start();
      ui.showToast(`Battle vs AI started, ${profile.username}!`);
    }
  }

  net = createNetworkClient({
    onOnlineUpdate: (list) => startup?.setOnlinePlayers(list),
    onMatchedRoom: (room) => {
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
    net.setIdentity({ username: profile.username, fighter, level: stats.level });
    const match = await net.findMatchOrAI(targetPlayerId);
    launchBattle({ profile, fighter, stats, match });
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
