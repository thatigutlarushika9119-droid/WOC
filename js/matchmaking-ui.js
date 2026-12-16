// Matchmaking screens: "Looking for an opponent…" (quick match), "Waiting for X to accept…"
// (challenge) and the incoming "X challenges you!" prompt. Built from DOM nodes with
// textContent only (player names are never treated as HTML).

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function makeOverlay(label) {
  const overlay = el('section', 'glass-overlay mm-overlay');
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', label);
  const panel = el('div', 'glass-panel glass-panel-compact mm-panel');
  const bar = el('div', 'login-rainbow-bar');
  bar.setAttribute('aria-hidden', 'true');
  const title = el('h2', 'mm-title');
  const text = el('p', 'mm-text');
  const timer = el('p', 'mm-timer');
  const actions = el('div', 'mm-actions');
  panel.append(bar, title, text, timer, actions);
  overlay.appendChild(panel);
  // Inside the app shell, like the game's own overlays (some browsers clip fixed layers that
  // sit outside it, because the page body does not scroll).
  (document.querySelector('.app-shell') || document.body).appendChild(overlay);
  return { overlay, title, text, timer, actions };
}

function button(label, primary, onClick) {
  const b = el('button', primary ? 'battle-btn mm-btn' : 'mm-btn mm-btn-ghost', label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

const REASONS = {
  declined: (n) => `${n} said no this time.`,
  busy: (n) => `${n} is already in a battle.`,
  offline: (n) => `${n} went offline.`,
  no_answer: (n) => `${n} didn't answer.`,
  self: () => "You can't challenge yourself.",
  unknown: (n) => `${n} is no longer online.`,
  offline_self: () => 'You are offline — check your internet and try again.'
};

export function describeDecline(reason, name = 'Player') {
  return (REASONS[reason] || REASONS.declined)(name);
}

export function createMatchmakingUI() {
  const wait = makeOverlay('Finding a match');
  const invite = makeOverlay('Battle invite');
  let waitTimer = null;
  let inviteTimer = null;
  let inviteFrom = null;

  function countdown(node, seconds, fmt, done) {
    let left = seconds;
    node.textContent = fmt(left);
    const id = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(id);
        node.textContent = fmt(0);
        done?.();
        return;
      }
      node.textContent = fmt(left);
    }, 1000);
    return id;
  }

  /** Quick search: Play AI now / Cancel. The network layer starts the AI itself after 20 s. */
  function showSearching({ seconds = 20, onPlayAI, onCancel }) {
    clearInterval(waitTimer);
    wait.title.textContent = '⚔️ Looking for an opponent…';
    wait.text.textContent = 'Anyone who taps Start Battle now will be matched with you.';
    wait.actions.replaceChildren(button('🤖 Play AI now', true, () => onPlayAI?.()), button('Cancel', false, () => onCancel?.()));
    waitTimer = countdown(wait.timer, seconds, (s) => (s > 0 ? `The AI steps in after ${s}s` : 'Starting vs AI…'));
    wait.overlay.hidden = false;
  }

  function setSearchInfo(others) {
    if (wait.overlay.hidden) return;
    wait.text.textContent = others > 0
      ? `${others} other player${others === 1 ? '' : 's'} online. Anyone who taps Start Battle will be matched with you.`
      : 'Nobody else is online right now. Share the link, or play the AI.';
  }

  /** Challenge sent: Cancel only. */
  function showChallenging({ name, seconds = 20, onCancel }) {
    clearInterval(waitTimer);
    wait.title.textContent = `⚔️ Challenging ${name}`;
    wait.text.textContent = `Waiting for ${name} to accept…`;
    wait.actions.replaceChildren(button('Cancel', false, () => onCancel?.()));
    waitTimer = countdown(wait.timer, seconds, (s) => (s > 0 ? `${s}s` : ''));
    wait.overlay.hidden = false;
  }

  function hideWaiting() {
    clearInterval(waitTimer);
    waitTimer = null;
    wait.overlay.hidden = true;
  }

  /** Incoming challenge. Only one prompt at a time; a newer invite replaces an older one. */
  function showInvite(from, { seconds = 20, onAccept, onDecline }) {
    clearInterval(inviteTimer);
    if (inviteFrom && inviteFrom.playerId !== from.playerId) onDecline?.(inviteFrom, true);
    inviteFrom = from;
    invite.title.textContent = `⚔️ ${from.username || 'A player'} challenges you!`;
    invite.text.textContent = `Level ${from.level || 1}. Accept to start an online battle now.`;
    invite.actions.replaceChildren(
      button('✅ Accept', true, () => {
        const f = inviteFrom;
        hideInvite();
        onAccept?.(f);
      }),
      button('Decline', false, () => {
        const f = inviteFrom;
        hideInvite();
        onDecline?.(f, false);
      })
    );
    inviteTimer = countdown(invite.timer, seconds, (s) => (s > 0 ? `${s}s to answer` : ''), () => hideInvite());
    invite.overlay.hidden = false;
  }

  function hideInvite(fromId = null) {
    if (fromId && inviteFrom && inviteFrom.playerId !== fromId) return;
    clearInterval(inviteTimer);
    inviteTimer = null;
    inviteFrom = null;
    invite.overlay.hidden = true;
  }

  return { showSearching, setSearchInfo, showChallenging, hideWaiting, showInvite, hideInvite, currentInvite: () => inviteFrom };
}
