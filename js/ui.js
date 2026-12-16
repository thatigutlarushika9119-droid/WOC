import { GAME_CONFIG } from './config.js';

function formatClock(sec) {
  const total = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatBuildTime(baseSec, workers) {
  const sec = baseSec / Math.max(1, workers);
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

export function createUI(game, { onReturnHome, onSendChat } = {}) {
  const el = {
    timer: document.getElementById('match-timer'),
    phasePill: document.getElementById('phase-pill'),
    fighterAvatar: document.getElementById('hud-fighter-avatar'),
    playerBadge: document.getElementById('player-name-badge'),
    levelBadge: document.getElementById('hud-level-badge'),
    chatToggleBtn: document.getElementById('chat-toggle-btn'),
    homeChatBtn: document.getElementById('home-chat-btn'),
    lobbyBtn: document.getElementById('lobby-btn'),
    resetBtn: document.getElementById('reset-btn'),

    zoomInBtn: document.getElementById('zoom-in-btn'),
    zoomOutBtn: document.getElementById('zoom-out-btn'),
    zoomResetBtn: document.getElementById('zoom-reset-btn'),

    homeVal: document.getElementById('side-home-val'),
    workerVal: document.getElementById('side-worker-val'),
    alpaVal: document.getElementById('side-alpa-val'),
    alpaRate: document.getElementById('side-alpa-rate'),
    thetaVal: document.getElementById('side-theta-val'),
    thetaRate: document.getElementById('side-theta-rate'),
    hintBar: document.getElementById('bottom-hint'),
    attackRedBtn: document.getElementById('attack-red-btn'),
    attackBlueBtn: document.getElementById('attack-blue-btn'),
    attackGreenBtn: document.getElementById('attack-green-btn'),
    attackRedCount: document.getElementById('attack-red-count'),
    attackBlueCount: document.getElementById('attack-blue-count'),
    attackGreenCount: document.getElementById('attack-green-count'),

    placementBanner: document.getElementById('placement-banner'),
    placementBannerText: document.getElementById('placement-banner-text'),
    placementCancelBtn: document.getElementById('placement-cancel-btn'),

    moveOptionsBar: document.getElementById('move-options-bar'),
    moveBannerText: document.getElementById('move-banner-text'),
    moveScoutBtn: document.getElementById('move-scout-btn'),
    moveCancelBtn: document.getElementById('move-cancel-btn'),

    buildOverlay: document.getElementById('build-overlay'),
    buildClose: document.getElementById('build-close'),
    buildGrid: document.getElementById('build-grid'),
    buildWorkersVal: document.getElementById('build-workers-val'),
    buildIdleInfo: document.getElementById('build-idle-info'),
    buildWorkerMinus: document.getElementById('build-w-minus'),
    buildWorkerPlus: document.getElementById('build-w-plus'),
    buildPresetBtns: document.querySelectorAll('[data-worker-preset]'),

    homeOverlay: document.getElementById('home-overlay'),
    homeClose: document.getElementById('home-close'),
    homeQueueInfo: document.getElementById('home-queue-info'),
    homePickVal: document.getElementById('home-pick-val'),
    homeTimeInfo: document.getElementById('home-time-info'),
    homeMinus: document.getElementById('home-minus'),
    homePlus: document.getElementById('home-plus'),
    homePresetBtns: document.querySelectorAll('[data-home-preset]'),
    homeConfirm: document.getElementById('home-confirm'),

    matchEndOverlay: document.getElementById('match-end-overlay'),
    resultBadge: document.getElementById('result-badge'),
    resultTitle: document.getElementById('result-title'),
    resultReason: document.getElementById('result-reason'),
    resultLevelBox: document.getElementById('result-level-box'),
    resultAgainBtn: document.getElementById('result-again-btn'),
    resultHomeBtn: document.getElementById('result-home-btn'),

    chatOverlay: document.getElementById('chat-overlay'),
    chatCloseBtn: document.getElementById('chat-close-btn'),
    chatMessages: document.getElementById('chat-messages'),
    chatForm: document.getElementById('chat-form'),
    chatInput: document.getElementById('chat-input'),

    toast: document.getElementById('toast')
  };

  let selectedBuildWorkers = 2;
  let activeHomeId = null;
  let selectedSpawnWorkers = 3;
  let toastTimeout = null;

  const buildingOrder = [
    'home',
    'alpaFactory',
    'thetaFactory',
    'redFactory',
    'blueFactory',
    'greenFactory'
  ];
  const buildCardRefs = new Map();

  function showToast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.add('visible');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      el.toast.classList.remove('visible');
    }, 2600);
  }

  function ensureBuildCards() {
    if (buildCardRefs.size > 0) return;
    el.buildGrid.innerHTML = '';

    for (const typeId of buildingOrder) {
      const def = GAME_CONFIG.buildings[typeId];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `build-card${def.armyColor ? ' is-military' : ''}`;
      const cardAccentMap = {
        home: '#ffc312',
        alpaFactory: '#00d2d3',
        thetaFactory: '#ff9f43',
        redFactory: '#ff4757',
        blueFactory: '#37a2ff',
        greenFactory: '#2ed573'
      };
      card.style.setProperty('--accent', def.armyColor || cardAccentMap[typeId] || '#ffffff');

      const costParts = [];
      if (def.costAlpa > 0) costParts.push(`${def.costAlpa} Home Food`);
      if (def.costTheta > 0) costParts.push(`${def.costTheta} Fast Food`);

      card.innerHTML = `
        <div class="card-top">
          <strong>${def.name}</strong>
          <span class="card-badge"></span>
        </div>
        <div class="card-meta">
          <span>${costParts.join(' • ')}</span>
          <span class="card-time"></span>
        </div>
      `;

      card.addEventListener('click', () => {
        const snap = game.getSnapshot();
        if (def.requiresCoreAll && !snap.militaryUnlocked) {
          showToast('Build Home, Home Food Factory, and Fast Food Factory first.');
          return;
        }
        if (snap.p1.alpa < def.costAlpa || snap.p1.theta < def.costTheta) {
          showToast('Not enough Home Food or Fast Food.');
          return;
        }
        if (snap.idleWorkers <= 0) {
          showToast('No idle workers available.');
          return;
        }
        game.setPendingPlacement({
          typeId,
          workerCount: selectedBuildWorkers
        });
        closeBuildMenu();
        showToast(`Tap grassland where to build ${def.name}`);
      });

      el.buildGrid.appendChild(card);
      buildCardRefs.set(typeId, {
        card,
        badge: card.querySelector('.card-badge'),
        time: card.querySelector('.card-time')
      });
    }
  }

  function renderBuildMenu() {
    ensureBuildCards();
    const snap = game.getSnapshot();
    const idleCount = snap.idleWorkers;
    selectedBuildWorkers = Math.max(1, Math.min(selectedBuildWorkers, Math.max(1, idleCount)));

    el.buildWorkersVal.textContent = idleCount > 0 ? String(selectedBuildWorkers) : '0';
    el.buildIdleInfo.textContent = `${idleCount} idle`;

    for (const typeId of buildingOrder) {
      const def = GAME_CONFIG.buildings[typeId];
      const ref = buildCardRefs.get(typeId);
      const locked = Boolean(def.requiresCoreAll && !snap.militaryUnlocked);
      const canAfford = snap.p1.alpa >= def.costAlpa && snap.p1.theta >= def.costTheta;
      const hasWorkers = idleCount > 0;

      ref.card.classList.toggle('is-locked', locked);
      ref.card.disabled = locked || !canAfford || !hasWorkers;

      const timeStr = idleCount > 0
        ? formatBuildTime(def.baseBuildSec, selectedBuildWorkers)
        : `${def.baseBuildSec}s`;
      ref.time.textContent = `⏱ ${timeStr}`;

      if (locked) {
        ref.badge.className = 'card-badge locked';
        ref.badge.textContent = 'Needs Core 3';
      } else if (!canAfford) {
        ref.badge.className = 'card-badge warn';
        ref.badge.textContent = 'Low Food';
      } else if (def.ratePerSec) {
        ref.badge.className = 'card-badge good';
        ref.badge.textContent = `+${def.ratePerSec}/s`;
      } else if (def.armyColor) {
        ref.badge.className = 'card-badge good';
        ref.badge.textContent = '20 HF + 20 FF / soldier';
      } else {
        ref.badge.className = 'card-badge good';
        ref.badge.textContent = '3s / worker';
      }
    }
  }

  function openBuildMenu() {
    const snap = game.getSnapshot();
    selectedBuildWorkers = Math.min(2, Math.max(1, snap.idleWorkers));
    renderBuildMenu();
    el.buildOverlay.hidden = false;
  }

  function closeBuildMenu() {
    el.buildOverlay.hidden = true;
  }

  function renderHomeMenu() {
    const snap = game.getSnapshot();
    const home = snap.p1.buildings.find((b) => b.id === activeHomeId);
    if (!home) {
      closeHomeMenu();
      return;
    }

    el.homePickVal.textContent = String(selectedSpawnWorkers);
    el.homeTimeInfo.textContent = `${selectedSpawnWorkers * GAME_CONFIG.workerSpawnSec}s total (${GAME_CONFIG.workerSpawnSec}s each)`;

    if (home.spawnQueue > 0) {
      const nextLeft = Math.max(0, GAME_CONFIG.workerSpawnSec - home.spawnTimer).toFixed(1);
      el.homeQueueInfo.textContent = `Active queue: ${home.spawnQueue} left (next in ${nextLeft}s)`;
    } else {
      el.homeQueueInfo.textContent = 'Ready to train workers (3s per worker)';
    }
  }

  function openHomeMenu(home) {
    activeHomeId = home.id;
    selectedSpawnWorkers = 3;
    renderHomeMenu();
    el.homeOverlay.hidden = false;
  }

  function closeHomeMenu() {
    el.homeOverlay.hidden = true;
    activeHomeId = null;
  }

  // Build menu worker controls
  el.buildClose.addEventListener('click', closeBuildMenu);
  el.buildOverlay.addEventListener('click', (e) => {
    if (e.target === el.buildOverlay) closeBuildMenu();
  });

  el.buildWorkerMinus.addEventListener('click', () => {
    selectedBuildWorkers = Math.max(1, selectedBuildWorkers - 1);
    renderBuildMenu();
  });

  el.buildWorkerPlus.addEventListener('click', () => {
    const idle = game.getSnapshot().idleWorkers;
    selectedBuildWorkers = Math.min(Math.max(1, idle), selectedBuildWorkers + 1);
    renderBuildMenu();
  });

  el.buildPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-worker-preset');
      const idle = Math.max(1, game.getSnapshot().idleWorkers);
      selectedBuildWorkers = val === 'max' ? idle : Math.min(idle, Number(val));
      renderBuildMenu();
    });
  });

  // Home worker picker controls
  el.homeClose.addEventListener('click', closeHomeMenu);
  el.homeOverlay.addEventListener('click', (e) => {
    if (e.target === el.homeOverlay) closeHomeMenu();
  });

  el.homeMinus.addEventListener('click', () => {
    selectedSpawnWorkers = Math.max(1, selectedSpawnWorkers - 1);
    renderHomeMenu();
  });

  el.homePlus.addEventListener('click', () => {
    selectedSpawnWorkers = Math.min(25, selectedSpawnWorkers + 1);
    renderHomeMenu();
  });

  el.homePresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedSpawnWorkers = Number(btn.getAttribute('data-home-preset'));
      renderHomeMenu();
    });
  });

  el.homeConfirm.addEventListener('click', () => {
    if (!activeHomeId) return;
    if (game.queueWorkersAtHome(activeHomeId, selectedSpawnWorkers)) {
      showToast(`Training ${selectedSpawnWorkers} worker(s) — 3s each`);
      closeHomeMenu();
    }
  });

  // Zoom controls
  el.zoomInBtn?.addEventListener('click', () => game.zoomIn());
  el.zoomOutBtn?.addEventListener('click', () => game.zoomOut());
  el.zoomResetBtn?.addEventListener('click', () => game.resetZoom());

  // Home lobby button
  el.lobbyBtn?.addEventListener('click', () => {
    closeBuildMenu();
    closeHomeMenu();
    game.pause();
    onReturnHome?.();
  });

  // Reset match
  el.resetBtn.addEventListener('click', () => {
    closeBuildMenu();
    closeHomeMenu();
    if (el.matchEndOverlay) el.matchEndOverlay.hidden = true;
    game.reset();
    game.start();
    showToast('New match started');
  });

  el.resultAgainBtn?.addEventListener('click', () => {
    if (el.matchEndOverlay) el.matchEndOverlay.hidden = true;
    closeBuildMenu();
    closeHomeMenu();
    game.reset();
    game.start();
    showToast('New match started!');
  });

  el.resultHomeBtn?.addEventListener('click', () => {
    if (el.matchEndOverlay) el.matchEndOverlay.hidden = true;
    closeBuildMenu();
    closeHomeMenu();
    game.pause();
    onReturnHome?.();
  });

  function setPlayerName(name, fighter, stats) {
    if (el.fighterAvatar) {
      if (fighter && (fighter.kind === 'men' || fighter.kind === 'women') && fighter.src) {
        el.fighterAvatar.src = fighter.src;
        el.fighterAvatar.alt = fighter.label || '';
        el.fighterAvatar.hidden = false;
      } else {
        el.fighterAvatar.hidden = true;
      }
    }
    if (el.playerBadge && name) {
      const prefix = fighter?.kind === 'emoji' && fighter.emoji ? `${fighter.emoji} ` : '';
      el.playerBadge.textContent = `${prefix}${name}`;
      el.playerBadge.hidden = false;
    }
    if (el.levelBadge && stats) {
      el.levelBadge.textContent = `Lv.${stats.level}`;
    }
  }

  function showMatchEnd({ winner, reason, updatedStats }) {
    closeBuildMenu();
    closeHomeMenu();
    if (!el.matchEndOverlay) return;

    if (winner === 'p1') {
      el.resultBadge.textContent = '🏆';
      el.resultTitle.textContent = 'Victory!';
      el.resultReason.textContent = reason;
      el.resultLevelBox.textContent = `⭐ Level Upgraded: Lv. ${updatedStats.previousLevel} → Lv. ${updatedStats.level}`;
    } else if (winner === 'p2') {
      el.resultBadge.textContent = '💀';
      el.resultTitle.textContent = 'Defeat';
      el.resultReason.textContent = reason;
      el.resultLevelBox.textContent = `⭐ Current Level: Lv. ${updatedStats.level}`;
    } else {
      el.resultBadge.textContent = '⚖️';
      el.resultTitle.textContent = 'Draw';
      el.resultReason.textContent = reason;
      el.resultLevelBox.textContent = `⭐ Current Level: Lv. ${updatedStats.level}`;
    }

    if (el.levelBadge && updatedStats) {
      el.levelBadge.textContent = `Lv.${updatedStats.level}`;
    }
    el.matchEndOverlay.hidden = false;
  }

  const handleColorAttack = (armyType) => {
    const res = game.attackByColor('p1', armyType);
    if (!res.ok) {
      showToast(res.reason);
    } else {
      const label = armyType.charAt(0).toUpperCase() + armyType.slice(1);
      showToast(`${label} Attack! ${res.sent} ${label} soldier(s) marching`);
    }
  };

  el.attackRedBtn?.addEventListener('click', () => handleColorAttack('red'));
  el.attackBlueBtn?.addEventListener('click', () => handleColorAttack('blue'));
  el.attackGreenBtn?.addEventListener('click', () => handleColorAttack('green'));

  el.placementCancelBtn?.addEventListener('click', () => {
    game.cancelPlacement();
    showToast('Placement cancelled');
  });

  el.moveCancelBtn?.addEventListener('click', () => {
    game.cancelSelection();
  });

  el.moveScoutBtn?.addEventListener('click', () => {
    game.moveSelectedUnitTo(0.5, 0.28);
  });

  function showMoveOptions(unit) {
    if (!el.moveOptionsBar) return;
    if (!unit) {
      el.moveOptionsBar.hidden = true;
      return;
    }
    const label = unit.armyType
      ? `${unit.armyType.charAt(0).toUpperCase() + unit.armyType.slice(1)} Soldier`
      : 'Worker';
    if (el.moveBannerText) {
      el.moveBannerText.textContent = `Move ${label} — tap destination`;
    }
    const snap = game.getSnapshot();
    if (el.moveScoutBtn) {
      el.moveScoutBtn.hidden = snap.elapsedSec < GAME_CONFIG.exploreUnlockSec;
    }
    el.moveOptionsBar.hidden = false;
  }

  function update(snap) {
    el.timer.textContent = formatClock(snap.elapsedSec);

    if (el.zoomResetBtn && typeof snap.zoom === 'number') {
      el.zoomResetBtn.textContent = `${snap.zoom.toFixed(1)}x`;
    }

    if (snap.phase === 'locked') {
      el.phasePill.textContent = 'Half Map';
      el.phasePill.dataset.phase = 'locked';
      el.hintBar.textContent = 'Tap worker to build • Double-tap unit to move';
    } else if (snap.phase === 'explore') {
      el.phasePill.textContent = 'Explore Open';
      el.phasePill.dataset.phase = 'explore';
      el.hintBar.textContent = 'Tap dark area to explore • Tap worker to build';
    } else {
      el.phasePill.textContent = 'Full Vision';
      el.phasePill.dataset.phase = 'full';
      el.hintBar.textContent = 'Tap worker to build • Double-tap unit to move';
    }

    el.homeVal.textContent = String(snap.counts.home);
    el.workerVal.textContent = `${snap.idleWorkers}/${snap.totalWorkers} W`;
    el.alpaVal.textContent = String(snap.alpa);
    el.alpaRate.textContent = snap.alpaRate > 0 ? `+${snap.alpaRate}/s` : '0/s';
    el.thetaVal.textContent = String(snap.theta);
    el.thetaRate.textContent = snap.thetaRate > 0 ? `+${snap.thetaRate}/s` : '0/s';

    if (el.placementBanner) {
      if (snap.pendingPlacement) {
        const def = GAME_CONFIG.buildings[snap.pendingPlacement.typeId];
        el.placementBannerText.textContent = `Tap grassland where to build ${def?.name || 'building'}`;
        el.placementBanner.hidden = false;
      } else {
        el.placementBanner.hidden = true;
      }
    }

    if (el.moveOptionsBar) {
      el.moveOptionsBar.hidden = !snap.selectedUnit;
    }

    const sc = snap.soldierCounts || { red: 0, blue: 0, green: 0 };
    const attackUnlocked = snap.elapsedSec >= GAME_CONFIG.exploreUnlockSec;
    if (el.attackRedCount) el.attackRedCount.textContent = `(${sc.red})`;
    if (el.attackBlueCount) el.attackBlueCount.textContent = `(${sc.blue})`;
    if (el.attackGreenCount) el.attackGreenCount.textContent = `(${sc.green})`;
    el.attackRedBtn?.classList.toggle('is-inactive', !attackUnlocked || sc.red === 0);
    el.attackBlueBtn?.classList.toggle('is-inactive', !attackUnlocked || sc.blue === 0);
    el.attackGreenBtn?.classList.toggle('is-inactive', !attackUnlocked || sc.green === 0);

    if (!el.homeOverlay.hidden) {
      renderHomeMenu();
    }
    if (!el.buildOverlay.hidden) {
      renderBuildMenu();
    }
  }

  function openChat() {
    if (!el.chatOverlay) return;
    el.chatOverlay.hidden = false;
    el.chatToggleBtn?.classList.remove('has-unread');
    el.homeChatBtn?.classList.remove('has-unread');
    setTimeout(() => el.chatInput?.focus(), 60);
  }

  function closeChat() {
    if (el.chatOverlay) el.chatOverlay.hidden = true;
  }

  function renderChatMessages(msgs, hasNew) {
    if (!el.chatMessages) return;
    if (!msgs || msgs.length === 0) {
      el.chatMessages.innerHTML = '<p class="chat-empty">No messages yet. Say hello!</p>';
      return;
    }
    el.chatMessages.innerHTML = '';
    for (const m of msgs) {
      const div = document.createElement('div');
      div.className = 'chat-msg';
      const head = document.createElement('div');
      head.className = 'chat-msg-head';
      const strong = document.createElement('strong');
      strong.textContent = m.username || 'Player';
      const timeSpan = document.createElement('span');
      timeSpan.textContent = m.time || '';
      head.appendChild(strong);
      head.appendChild(timeSpan);
      const body = document.createElement('div');
      body.textContent = m.text || '';
      div.appendChild(head);
      div.appendChild(body);
      el.chatMessages.appendChild(div);
    }
    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
    if (hasNew && el.chatOverlay?.hidden) {
      el.chatToggleBtn?.classList.add('has-unread');
      el.homeChatBtn?.classList.add('has-unread');
    }
  }

  el.chatToggleBtn?.addEventListener('click', openChat);
  el.chatCloseBtn?.addEventListener('click', closeChat);
  el.chatOverlay?.addEventListener('click', (e) => {
    if (e.target === el.chatOverlay) closeChat();
  });
  el.chatForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const txt = (el.chatInput?.value || '').trim();
    if (!txt) return;
    el.chatInput.value = '';
    const ok = await onSendChat?.(txt);
    if (!ok) {
      showToast('Chat requires online server connection.');
    }
  });

  return {
    update,
    setPlayerName,
    showMatchEnd,
    showMoveOptions,
    openBuildMenu,
    openHomeMenu,
    openChat,
    renderChatMessages,
    showToast
  };
}
