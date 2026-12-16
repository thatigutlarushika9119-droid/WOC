// Fighter options: Men (5 looks), Women (5 looks), or standard Emojis (all with equal power)

export const FIGHTER_STORAGE_KEY = 'woc_selected_fighter';

export const STANDARD_EMOJIS = [
  '😎', '🔥', '🦁', '⚡',
  '🦊', '🐉', '👑', '🥷',
  '🤖', '💎', '🌟', '⚔️'
];

export const MEN_FIGHTERS = [
  { id: 'man-lightning', label: 'Storm Striker', src: './assets/fighters/man-lightning.jpg' },
  { id: 'man-red', label: 'Crimson Blade', src: './assets/fighters/man-red.jpg' },
  { id: 'man-shadow', label: 'Shadow Phantom', src: './assets/fighters/man-shadow.jpg' },
  { id: 'man-ice', label: 'Frost Warden', src: './assets/fighters/man-ice.jpg' },
  { id: 'man-green', label: 'Emerald Titan', src: './assets/fighters/man-green.jpg' }
];

export const WOMEN_FIGHTERS = [
  { id: 'woman-lightning', label: 'Storm Valkyrie', src: './assets/fighters/woman-lightning.jpg' },
  { id: 'woman-cosmic', label: 'Astral Nova', src: './assets/fighters/woman-cosmic.jpg' },
  { id: 'woman-ice', label: 'Frost Empress', src: './assets/fighters/woman-ice.jpg' },
  { id: 'woman-green', label: 'Verdant Guardian', src: './assets/fighters/woman-green.jpg' },
  { id: 'woman-red', label: 'Crimson Flame', src: './assets/fighters/woman-red.jpg' }
];

export function getSavedFighter() {
  try {
    const raw = localStorage.getItem(FIGHTER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.kind === 'men') {
        const found = MEN_FIGHTERS.find((f) => f.id === parsed.variantId) || MEN_FIGHTERS[0];
        return { kind: 'men', variantId: found.id, src: found.src, emoji: '👨', label: found.label };
      }
      if (parsed && parsed.kind === 'women') {
        const found = WOMEN_FIGHTERS.find((f) => f.id === parsed.variantId) || WOMEN_FIGHTERS[0];
        return { kind: 'women', variantId: found.id, src: found.src, emoji: '👩', label: found.label };
      }
      if (parsed && parsed.kind === 'emoji' && parsed.emoji) {
        return { kind: 'emoji', emoji: parsed.emoji, label: `Emoji ${parsed.emoji}` };
      }
    }
  } catch {
    // ignore storage errors
  }
  const def = MEN_FIGHTERS[0];
  return { kind: 'men', variantId: def.id, src: def.src, emoji: '👨', label: def.label };
}

export function saveFighter(fighter) {
  try {
    localStorage.setItem(FIGHTER_STORAGE_KEY, JSON.stringify(fighter));
  } catch {
    // ignore storage errors
  }
  return fighter;
}

export function renderFighterGraphic(fighter) {
  if ((fighter.kind === 'men' || fighter.kind === 'women') && fighter.src) {
    return `<img src="${fighter.src}" alt="${fighter.label}" class="fighter-portrait-img">`;
  }
  return `<div class="fighter-emoji-display" aria-hidden="true">${fighter.emoji || '😎'}</div>`;
}
