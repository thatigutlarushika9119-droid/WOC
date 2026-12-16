import {
  STANDARD_EMOJIS,
  MEN_FIGHTERS,
  WOMEN_FIGHTERS,
  getSavedFighter,
  saveFighter,
  renderFighterGraphic
} from './fighters.js';

const PROFILE_KEY = 'woc_player_profile';
const STATS_KEY = 'woc_player_stats';

export function getPlayerStats() {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.level === 'number') {
        return {
          level: Math.max(1, Math.floor(parsed.level)),
          wins: Math.max(0, Math.floor(parsed.wins || 0)),
          matches: Math.max(0, Math.floor(parsed.matches || 0))
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { level: 1, wins: 0, matches: 0 };
}

export function recordMatchResult(won) {
  const stats = getPlayerStats();
  stats.matches += 1;
  const previousLevel = stats.level;
  if (won) {
    stats.wins += 1;
    stats.level += 1;
  }
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // ignore storage errors
  }
  return { ...stats, previousLevel, upgraded: won };
}

export function getSavedProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.username === 'string' && parsed.username.trim() && parsed.dob) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveProfile(username, dob) {
  const profile = {
    username: username.trim(),
    dob,
    createdAt: new Date().toISOString()
  };
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
  return profile;
}

export function runStartupFlow({ onStartBattle, onUpdateIdentity, onChallengePlayer, onOpenChat }) {
  const introScreen = document.getElementById('intro-screen');
  const introVideo = document.getElementById('intro-video');
  const introProgressBar = document.getElementById('intro-progress-bar');
  const introTimerPill = document.getElementById('intro-timer-pill');
  const soundBtn = document.getElementById('intro-sound-btn');
  const skipBtn = document.getElementById('intro-skip-btn');

  const loginScreen = document.getElementById('login-screen');
  const loginForm = document.getElementById('login-form');
  const usernameInput = document.getElementById('login-username');
  const dobInput = document.getElementById('login-dob');
  const loginError = document.getElementById('login-error');

  const homeScreen = document.getElementById('home-screen');
  const pickMenBtn = document.getElementById('pick-men-btn');
  const pickWomenBtn = document.getElementById('pick-women-btn');
  const variantLabel = document.getElementById('variant-picker-label');
  const variantGrid = document.getElementById('variant-grid');
  const emojiGrid = document.getElementById('emoji-grid');
  const pickedShowcase = document.getElementById('picked-showcase');
  const pickedLabel = document.getElementById('picked-label');
  const homeLevelPill = document.getElementById('home-level-pill');
  const homeChatBtn = document.getElementById('home-chat-btn');
  const playersList = document.getElementById('players-list');
  const startBattleBtn = document.getElementById('start-battle-btn');

  if (dobInput) {
    dobInput.max = new Date().toISOString().split('T')[0];
  }

  let currentProfile = getSavedProfile();
  let selectedFighter = getSavedFighter();
  let activeGenderTab = selectedFighter.kind === 'women' ? 'women' : 'men';
  let onlinePlayers = [];
  let introFinished = false;
  let introBlobUrl = null;
  let introHardTimer = null;
  let introProgressTimer = null;
  let emojiBtns = [];

  homeChatBtn?.addEventListener('click', () => onOpenChat?.());

  function renderVariantGrid() {
    if (!variantGrid) return;
    const list = activeGenderTab === 'women' ? WOMEN_FIGHTERS : MEN_FIGHTERS;
    if (variantLabel) {
      variantLabel.textContent = activeGenderTab === 'women' ? 'Women Looks' : 'Men Looks';
    }
    variantGrid.innerHTML = '';

    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'variant-btn';
      btn.title = item.label;
      btn.setAttribute('aria-label', item.label);
      const isSelected =
        selectedFighter.kind === activeGenderTab && selectedFighter.variantId === item.id;
      btn.classList.toggle('is-active', isSelected);

      const img = document.createElement('img');
      img.src = item.src;
      img.alt = item.label;
      btn.appendChild(img);

      btn.addEventListener('click', () => {
        selectedFighter = saveFighter({
          kind: activeGenderTab,
          variantId: item.id,
          src: item.src,
          emoji: activeGenderTab === 'women' ? '👩' : '👨',
          label: item.label
        });
        renderHomePage();
      });

      variantGrid.appendChild(btn);
    }
  }

  function renderPlayersPanel() {
    if (!playersList) return;
    const stats = getPlayerStats();
    const name = currentProfile?.username || 'Commander';
    let html = `
      <div class="player-chip">
        <strong>👑 ${escapeHtml(name)}</strong>
        <small>⭐ Level ${stats.level} • Wins: ${stats.wins}</small>
      </div>
    `;

    if (onlinePlayers.length > 0) {
      for (const op of onlinePlayers) {
        const statusText = op.status === 'waiting' ? 'Looking for a battle' : op.status === 'in_game' ? 'In a battle' : op.status === 'in_ai' ? 'Playing the AI' : 'Online';
        const free = op.status === 'lobby' || op.status === 'waiting';
        html += `
          <div class="player-chip">
            <strong>${free ? '🟢' : '🔴'} ${escapeHtml(op.username || 'Player')}</strong>
            <small>⭐ Lv. ${op.level || 1} • ${statusText}</small>
            ${free ? `<button type="button" class="challenge-btn" data-challenge-id="${escapeHtml(op.playerId)}">⚔️ Challenge</button>` : '<small class="busy-note">Busy — try again soon</small>'}
          </div>
        `;
      }
    } else {
      html += `
        <div class="player-chip is-opponent">
          <strong>🤖 AI Opponent</strong>
          <small>Auto-plays if no player online</small>
        </div>
      `;
    }

    playersList.innerHTML = html;
    playersList.querySelectorAll('[data-challenge-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-challenge-id');
        if (homeScreen) homeScreen.hidden = true;
        onChallengePlayer?.({
          profile: currentProfile || { username: 'Commander', dob: '' },
          fighter: selectedFighter,
          stats: getPlayerStats(),
          targetPlayerId: targetId
        });
      });
    });
  }

  function renderHomePage() {
    if (!homeScreen) return;
    homeScreen.hidden = false;

    const stats = getPlayerStats();
    if (homeLevelPill) {
      homeLevelPill.textContent = `⭐ Lv. ${stats.level}`;
    }

    onUpdateIdentity?.({
      username: currentProfile?.username || 'Commander',
      fighter: selectedFighter,
      level: stats.level
    });

    // Right panel: Logged-in player + online players (or AI fallback)
    renderPlayersPanel();

    // Left panel: Men / Women / Looks / Emoji active states
    pickMenBtn?.classList.toggle('is-active', selectedFighter.kind === 'men');
    pickWomenBtn?.classList.toggle('is-active', selectedFighter.kind === 'women');
    renderVariantGrid();

    for (const btn of emojiBtns) {
      btn.classList.toggle(
        'is-active',
        selectedFighter.kind === 'emoji' && btn.dataset.emoji === selectedFighter.emoji
      );
    }

    // Middle panel: Picked player showcase
    if (pickedShowcase) {
      pickedShowcase.innerHTML = renderFighterGraphic(selectedFighter);
    }
    if (pickedLabel) {
      pickedLabel.textContent =
        selectedFighter.kind === 'emoji'
          ? `Emoji ${selectedFighter.emoji}`
          : selectedFighter.label;
    }
  }

  function buildEmojiPicker() {
    if (!emojiGrid || emojiBtns.length > 0) return;
    emojiGrid.innerHTML = '';
    for (const emoji of STANDARD_EMOJIS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emoji-btn';
      btn.dataset.emoji = emoji;
      btn.textContent = emoji;
      btn.setAttribute('aria-label', `Pick emoji ${emoji}`);
      btn.addEventListener('click', () => {
        selectedFighter = saveFighter({ kind: 'emoji', emoji, label: `Emoji ${emoji}` });
        renderHomePage();
      });
      emojiGrid.appendChild(btn);
      emojiBtns.push(btn);
    }
  }

  buildEmojiPicker();

  pickMenBtn?.addEventListener('click', () => {
    activeGenderTab = 'men';
    const def = MEN_FIGHTERS[0];
    selectedFighter = saveFighter({
      kind: 'men',
      variantId: def.id,
      src: def.src,
      emoji: '👨',
      label: def.label
    });
    renderHomePage();
  });

  pickWomenBtn?.addEventListener('click', () => {
    activeGenderTab = 'women';
    const def = WOMEN_FIGHTERS[0];
    selectedFighter = saveFighter({
      kind: 'women',
      variantId: def.id,
      src: def.src,
      emoji: '👩',
      label: def.label
    });
    renderHomePage();
  });

  startBattleBtn?.addEventListener('click', () => {
    if (homeScreen) homeScreen.hidden = true;
    const profile = currentProfile || { username: 'Commander', dob: '' };
    onStartBattle({ profile, fighter: selectedFighter, stats: getPlayerStats() });
  });

  function openAfterIntro() {
    currentProfile = getSavedProfile();
    if (currentProfile) {
      renderHomePage();
    } else if (loginScreen) {
      loginScreen.hidden = false;
      setTimeout(() => usernameInput?.focus(), 80);
    } else {
      renderHomePage();
    }
  }

  const MAX_INTRO_SEC = 10;

  function finishIntro() {
    if (introFinished) return;
    introFinished = true;

    clearTimeout(introHardTimer);
    cancelAnimationFrame(introProgressTimer);

    if (introVideo) {
      try {
        introVideo.pause();
        introVideo.removeAttribute('src');
        introVideo.load();
      } catch {
        // ignore cleanup errors
      }
    }
    if (introBlobUrl) {
      URL.revokeObjectURL(introBlobUrl);
      introBlobUrl = null;
    }
    if (introScreen) {
      introScreen.hidden = true;
    }
    openAfterIntro();
  }

  if (soundBtn && introVideo) {
    soundBtn.addEventListener('click', () => {
      introVideo.muted = !introVideo.muted;
      soundBtn.textContent = introVideo.muted ? '🔇 Sound Off' : '🔊 Sound On';
      if (introVideo.paused && !introFinished) {
        introVideo.play().catch(() => {});
      }
    });
  }

  if (skipBtn) {
    skipBtn.addEventListener('click', finishIntro);
  }

  if (introVideo) {
    introVideo.muted = true;
    introVideo.defaultMuted = true;
    introVideo.playsInline = true;

    let playStartedAt = null;
    let lastVidTime = -1;
    let lastVidAdvanceAt = 0;

    const updateIntroFrame = () => {
      if (introFinished) return;
      const now = performance.now();
      const vidTime = introVideo.currentTime || 0;

      // Stall watchdog: if video stops advancing mid-play, nudge past the stuck frame
      if (playStartedAt !== null && !introVideo.paused) {
        if (Math.abs(vidTime - lastVidTime) > 0.01) {
          lastVidTime = vidTime;
          lastVidAdvanceAt = now;
        } else if (now - lastVidAdvanceAt > 700 && introVideo.readyState >= 2) {
          lastVidAdvanceAt = now;
          try {
            introVideo.currentTime = Math.min(MAX_INTRO_SEC - 0.1, vidTime + 0.08);
            introVideo.play().catch(() => {});
          } catch {
            // ignore seek error
          }
        }
      }

      const wallTime = playStartedAt ? (now - playStartedAt) / 1000 : 0;
      const elapsed = Math.max(vidTime, wallTime);
      const pct = Math.min(100, (elapsed / MAX_INTRO_SEC) * 100);
      const remain = Math.max(0, Math.ceil(MAX_INTRO_SEC - elapsed));

      if (introProgressBar) introProgressBar.style.width = `${pct.toFixed(1)}%`;
      if (introTimerPill) introTimerPill.textContent = `${remain}s`;

      if (elapsed >= MAX_INTRO_SEC) {
        finishIntro();
        return;
      }
      introProgressTimer = requestAnimationFrame(updateIntroFrame);
    };

    const startPlaybackClock = () => {
      if (playStartedAt !== null || introFinished) return;
      playStartedAt = performance.now();
      lastVidAdvanceAt = playStartedAt;
      clearTimeout(introHardTimer);
      introHardTimer = setTimeout(finishIntro, MAX_INTRO_SEC * 1000 + 150);
      cancelAnimationFrame(introProgressTimer);
      introProgressTimer = requestAnimationFrame(updateIntroFrame);
    };

    const tryPlay = () => {
      if (introFinished) return;
      const p = introVideo.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // If autoplay blocked, tapping video or Sound/Skip starts/advances
        });
      }
    };

    introVideo.addEventListener('playing', startPlaybackClock, { once: true });
    introVideo.addEventListener('ended', finishIntro);
    introVideo.addEventListener('error', finishIntro);
    introVideo.addEventListener('click', () => {
      if (introVideo.paused && !introFinished) tryPlay();
    });

    // Safety cap if playback never starts within 12s
    introHardTimer = setTimeout(finishIntro, 12000);

    // Preload whole MP4 into RAM as a Blob and wait for canplaythrough before playing once
    fetch('./assets/intro.mp4')
      .then((res) => {
        if (!res.ok) throw new Error('Video fetch failed');
        return res.blob();
      })
      .then((blob) => {
        if (introFinished) return;
        introBlobUrl = URL.createObjectURL(blob);
        introVideo.src = introBlobUrl;
        introVideo.addEventListener('canplaythrough', () => {
          if (!introFinished) tryPlay();
        }, { once: true });
        introVideo.load();
      })
      .catch(() => {
        if (introFinished) return;
        introVideo.src = './assets/intro.mp4';
        tryPlay();
      });
  } else {
    finishIntro();
  }

  if (loginForm) {
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const username = (usernameInput?.value || '').trim();
      const dob = dobInput?.value || '';

      if (username.length < 2) {
        if (loginError) loginError.textContent = 'Please enter a username (at least 2 characters).';
        usernameInput?.focus();
        return;
      }

      if (!dob) {
        if (loginError) loginError.textContent = 'Please select your date of birth.';
        dobInput?.focus();
        return;
      }

      const today = new Date().toISOString().split('T')[0];
      if (dob > today) {
        if (loginError) loginError.textContent = 'Date of birth cannot be in the future.';
        dobInput?.focus();
        return;
      }

      if (loginError) loginError.textContent = '';
      currentProfile = saveProfile(username, dob);
      if (loginScreen) loginScreen.hidden = true;
      renderHomePage();
    });
  }

  return {
    openHomePage: () => {
      currentProfile = getSavedProfile();
      renderHomePage();
    },
    hideHomePage: () => {
      if (homeScreen) homeScreen.hidden = true;
    },
    setOnlinePlayers: (list) => {
      onlinePlayers = Array.isArray(list) ? list : [];
      if (homeScreen && !homeScreen.hidden) {
        renderPlayersPanel();
      }
    }
  };
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
