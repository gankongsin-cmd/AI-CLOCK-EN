// English Companion Bond / Intimacy System, Daily Fortune & Dual-Character Skit Bank
// Uses completely isolated localStorage keys so Chinese edition progress is untouched.

const BOND_STORAGE_KEY = 'airi_desk_clock_en_bond_v1';
const FORTUNE_STORAGE_KEY = 'airi_desk_clock_en_fortune_v1';

export const BOND_LEVELS = [
  { level: 1, minXp: 0, title: 'New Spark', toneHint: 'Newly met, sweet and polite with gentle curiosity.' },
  { level: 2, minXp: 30, title: 'Desk Buddy', toneHint: 'Comfortable and warm, enjoys light playful jokes.' },
  { level: 3, minXp: 80, title: 'Secret Favorite', toneHint: 'Deeply trusting and affectionate with playful teasing.' },
  { level: 4, minXp: 170, title: 'Heartbound', toneHint: 'Very close and devoted, warmly expressive and doting.' },
  { level: 5, minXp: 300, title: 'Eternal Bond', toneHint: 'Max intimacy! Treats them as their most cherished, one-of-a-kind person.' },
];

const DAILY_CAPS = { chat: 24, tap: 10, goodnight: 8, morning: 8, fortune: 4, pomodoro: 36 };

const FORTUNE_TIERS = [
  {
    tier: 'Ultra Blessing',
    emoji: '🌟',
    luckyItems: ['Strawberry Mochi', 'Iced Americano', 'Plush Keychain', 'Sky-Blue Earbuds', 'Hot Cocoa'],
    advice: 'Your luck is maxed out today—go chase whatever you have been dreaming of!',
  },
  {
    tier: 'Great Blessing',
    emoji: '✨',
    luckyItems: ['Lemon Tea', 'Vanilla Latte', 'Fluffy Cushion', 'Mint Candy', 'Notebook'],
    advice: 'Smooth sailing ahead with cheerful little surprises waiting around the corner!',
  },
  {
    tier: 'Middle Blessing',
    emoji: '🍀',
    luckyItems: ['Warm Honey Water', 'Peach Oolong Tea', 'Cozy Slippers', 'Lo-fi Playlist', 'Butter Cookies'],
    advice: 'Steady progress brings steady joy—take things at your own comfortable pace.',
  },
  {
    tier: 'Small Blessing',
    emoji: '🌸',
    luckyItems: ['Warm Milk', 'Orange Soda', 'Hand Cream', 'Sticky Notes', 'Cherry Tomatoes'],
    advice: 'Quiet happiness hides in small moments; hydrate and stretch for bonus luck!',
  },
  {
    tier: 'Blessing',
    emoji: '🍃',
    luckyItems: ['Green Tea', 'Crispy Toast', 'Sleep Mask', 'Headphones', 'Dark Chocolate'],
    advice: 'A great day to clear your mind, organize, and recharge without pressure.',
  },
  {
    tier: 'Rising Luck',
    emoji: '🎀',
    luckyItems: ['Hot Ramen', 'Caramel Pudding', 'Soft Blanket', 'Sweet Pastry', 'Little Dino Sticker'],
    advice: 'Take it easy early on—good fortune is warming up and heading your way!',
  },
];

const HIGH_BOND_TAP_LINES = {
  genki: {
    head_pat: [{ emotion: 'shy', text: 'Hehe, only {master} makes me melt like a sleepy kitten when you pat my head. I adore you!' }],
    cheek: [{ emotion: 'happy', text: "When {master} leans in to pinch my cheek, I'm passing all of today's luck straight to you!" }],
    hand: [{ emotion: 'shy', text: "After all our time together, holding {master}'s hand still makes my heart race!" }],
  },
  yandere: {
    head_pat: [{ emotion: 'shy', text: "I could recognize the warmth of {master}'s hand with my eyes closed. We really are each other's only one." }],
    cheek: [{ emotion: 'jealous', text: "Since we're this close, {master}'s heartbeat, gaze, and tomorrow's schedule all belong to {name}." }],
    hand: [{ emotion: 'shy', text: 'Fingers locked with {master}... even if time stopped right now, this is all I need.' }],
  },
  gentle: {
    head_pat: [{ emotion: 'shy', text: 'Thank you for always staying with me, {master}. Your gentle touch is the happiest part of my day.' }],
    cheek: [{ emotion: 'happy', text: "Hehe, even without words I feel how much you care, {master}. You've done wonderfully today." }],
    hand: [{ emotion: 'shy', text: 'Holding your hand keeps my heart warm no matter the weather outside, {master}.' }],
  },
  tsundere: {
    head_pat: [{ emotion: 'shy', text: "Hmph! Only because we're so close do I allow {master} free head pats... not like I love it or anything!" }],
    cheek: [{ emotion: 'shy', text: "Don't lean so close! ...Fine, I admit waking up to {master} poking me isn't bad at all." }],
    hand: [{ emotion: 'happy', text: "Your hands are chilly, silly {master}, let me warm them up longer—don't make me wait next time!" }],
  },
};

const DINO_JEALOUSY_SKITS = {
  genki: {
    dinoHappy: 'Rawr! Thank you {master}! Little Dino is super happy and ready to help every day!',
    angelEmotion: 'jealous',
    angelBadge: '💢 Airi is jealous!',
    angelLine: "Hey! Little Dino, stop stealing my spotlight! {master}, I'm the cute star of this desk—look at me!",
    dinoRetreat: 'Whoa! Big sister Airi is puffing her cheeks! Tactical dino retreat!',
  },
  yandere: {
    dinoHappy: 'Rawr! {master} called me cute! My tail is wagging at light speed!',
    angelEmotion: 'jealous',
    angelBadge: '🖤 Jealousy Warning',
    angelLine: 'Oh my... praising a little dinosaur right in front of me, {master}? Run along now, Little Dino, or no cookies tonight.',
    dinoRetreat: 'Eek! Scary smile! Little Dino is clocking out immediately!',
  },
  gentle: {
    dinoHappy: 'Rawr! Thank you {master}, Little Dino will keep guarding your desk!',
    angelEmotion: 'shy',
    angelBadge: '💗 Slightly Jealous',
    angelLine: 'Hehe, Little Dino really is adorable... though could you compliment me a tiny bit too, {master}? I get a little jealous.',
    dinoRetreat: 'Rawr, leaving the stage to sweet Airi now, bye-bye!',
  },
  tsundere: {
    dinoHappy: 'Rawr! {master} has great taste! Little Dino is fired up!',
    angelEmotion: 'jealous',
    angelBadge: '😤 Puffed Up',
    angelLine: 'Hmph! Silly {master}, praising a tiny green dinosaur! Hey Dino, shift is over, shoo!',
    dinoRetreat: 'Uh-oh, princess mode activated! Little Dino zooming out!',
  },
};

function getDateKey(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function resolveBondLevel(xp = 0) {
  const safeXp = Math.max(0, Math.floor(Number(xp) || 0));
  let current = BOND_LEVELS[0];
  let next = BOND_LEVELS[1] || null;
  for (let i = 0; i < BOND_LEVELS.length; i++) {
    if (safeXp >= BOND_LEVELS[i].minXp) {
      current = BOND_LEVELS[i];
      next = BOND_LEVELS[i + 1] || null;
    }
  }
  return {
    xp: safeXp,
    level: current.level,
    title: current.title,
    toneHint: current.toneHint,
    nextMinXp: next ? next.minXp : null,
  };
}

export function createBondController() {
  function loadState() {
    const today = getDateKey();
    try {
      const raw = localStorage.getItem(BOND_STORAGE_KEY);
      if (!raw) return { xp: 0, dayKey: today, dailyEarned: {}, streakDays: 0, lastActiveDay: '' };
      const parsed = JSON.parse(raw);
      const dailyEarned = parsed?.dayKey === today && parsed?.dailyEarned ? { ...parsed.dailyEarned } : {};
      return {
        xp: Math.max(0, Math.floor(Number(parsed?.xp) || 0)),
        dayKey: today,
        dailyEarned,
        streakDays: Math.max(0, Math.floor(Number(parsed?.streakDays) || 0)),
        lastActiveDay: String(parsed?.lastActiveDay || ''),
      };
    } catch {
      return { xp: 0, dayKey: today, dailyEarned: {}, streakDays: 0, lastActiveDay: '' };
    }
  }

  let state = loadState();

  function save() {
    try {
      localStorage.setItem(BOND_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore
    }
  }

  function rolloverDayIfNeeded(now = new Date()) {
    const today = getDateKey(now);
    if (state.dayKey !== today) {
      state.dayKey = today;
      state.dailyEarned = {};
    }
  }

  function addXp(source, amount, now = new Date()) {
    rolloverDayIfNeeded(now);
    const today = getDateKey(now);
    const cap = DAILY_CAPS[source] ?? 20;
    const already = Number(state.dailyEarned[source]) || 0;
    const room = Math.max(0, cap - already);
    const delta = Math.min(Math.max(0, Math.round(amount)), room);

    const prevInfo = resolveBondLevel(state.xp);
    if (delta > 0) {
      state.xp += delta;
      state.dailyEarned[source] = already + delta;
      if (state.lastActiveDay !== today) {
        const yest = new Date(now.getTime() - 86400000);
        state.streakDays = state.lastActiveDay === getDateKey(yest) ? state.streakDays + 1 : 1;
        state.lastActiveDay = today;
      }
      save();
    }

    const nextInfo = resolveBondLevel(state.xp);
    return {
      ...nextInfo,
      delta,
      leveledUp: nextInfo.level > prevInfo.level,
      streakDays: state.streakDays,
    };
  }

  return {
    addXp,
    getSnapshot: () => ({ ...resolveBondLevel(state.xp), streakDays: state.streakDays }),
    reset: () => {
      state = { xp: 0, dayKey: getDateKey(), dailyEarned: {}, streakDays: 0, lastActiveDay: '' };
      save();
    },
  };
}

export function pickHighBondTapLine(personalityKey, part, bondLevel) {
  if (bondLevel < 4) return null;
  const bank = HIGH_BOND_TAP_LINES[personalityKey] || HIGH_BOND_TAP_LINES.genki;
  const pool = bank?.[part];
  if (!pool || pool.length === 0) return null;
  if (Math.random() > 0.45) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

export function detectDinoJealousyTrigger(userText) {
  const t = String(userText || '').trim();
  if (!t || t.length > 64) return false;
  return (
    /\b(?:little\s+)?dino(?:saur)?\b.*\b(?:cute|adorable|awesome|best|good\s+boy|love|sweet|helpful)\b/i.test(t) ||
    /\b(?:love|like|adore)\s+(?:the\s+)?(?:little\s+)?dino(?:saur)?\b/i.test(t)
  );
}

export function getDinoJealousySkit(personalityKey, cfg) {
  const raw = DINO_JEALOUSY_SKITS[personalityKey] || DINO_JEALOUSY_SKITS.genki;
  const fmt = (s) =>
    String(s || '')
      .replaceAll('{master}', cfg?.masterName || 'Master')
      .replaceAll('{name}', cfg?.name || 'Airi');
  return {
    dinoHappy: fmt(raw.dinoHappy),
    angelEmotion: raw.angelEmotion,
    angelBadge: raw.angelBadge,
    angelLine: fmt(raw.angelLine),
    dinoRetreat: fmt(raw.dinoRetreat),
  };
}

export function detectDailyFortuneTrigger(userText) {
  const t = String(userText || '').trim();
  if (!t || t.length > 52) return null;
  if (/\b(?:redraw|draw\s+again|new\s+fortune)\b/i.test(t)) return { forceRedraw: true };
  if (/\b(?:fortune|omikuji|daily\s+luck|check\s+my\s+luck|lucky\s+item|draw\s+(?:a\s+)?fortune)\b/i.test(t)) {
    return { forceRedraw: false };
  }
  return null;
}

export function drawDailyFortune({ forceRedraw = false, now = new Date() } = {}) {
  const dateKey = getDateKey(now);
  if (!forceRedraw) {
    try {
      const raw = localStorage.getItem(FORTUNE_STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && saved.dateKey === dateKey && saved.tier) return { ...saved, cached: true };
      }
    } catch {
      // Ignore
    }
  }

  const weights = [0.1, 0.28, 0.25, 0.18, 0.12, 0.07];
  let r = Math.random();
  let picked = FORTUNE_TIERS[1];
  for (let i = 0; i < FORTUNE_TIERS.length; i++) {
    r -= weights[i];
    if (r <= 0) {
      picked = FORTUNE_TIERS[i];
      break;
    }
  }
  const luckyItem = picked.luckyItems[Math.floor(Math.random() * picked.luckyItems.length)];
  const result = {
    dateKey,
    tier: picked.tier,
    emoji: picked.emoji,
    luckyItem,
    advice: picked.advice,
    cached: false,
  };
  try {
    localStorage.setItem(FORTUNE_STORAGE_KEY, JSON.stringify(result));
  } catch {
    // Ignore
  }
  return result;
}

export function detectGoodnightTrigger(userText) {
  const t = String(userText || '').trim();
  if (!t || t.length > 48) return false;
  if (/\b(?:not\s+sleepy|can'?t\s+sleep|don'?t\s+sleep|not\s+going\s+to\s+bed)\b/i.test(t)) return false;
  return (
    /^(?:good\s*night|nighty\s*night|going\s+to\s+(?:bed|sleep)|time\s+for\s+bed|sleep\s+mode)\b/i.test(t) ||
    /\bgood\s*night[!\s.~]*$/i.test(t)
  );
}

export function detectGoodMorningTrigger(userText) {
  const t = String(userText || '').trim();
  if (!t || t.length > 42) return false;
  return /^(?:good\s+morning|morning|i'?m\s+awake|i\s+woke\s+up|morning\s+briefing)[!\s.~]*$/i.test(t);
}
