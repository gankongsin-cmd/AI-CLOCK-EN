// Lightweight English Voice Countdown Timer & Pomodoro Parser & Controller
// Persists in isolated English localStorage key; wall-clock endAt prevents drift.

const TIMER_STORAGE_KEY = 'airi_desk_clock_en_timer_v1';
const MIN_TIMER_SEC = 5;
const MAX_TIMER_SEC = 12 * 3600;

const WORD_NUMS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, half: 0.5,
};

export function parseEnglishNumber(raw) {
  const s = String(raw || '').toLowerCase().trim().replace(/-/g, ' ');
  if (!s) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s in WORD_NUMS) return WORD_NUMS[s];
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 2 && parts[0] in WORD_NUMS && parts[1] in WORD_NUMS) {
    return WORD_NUMS[parts[0]] + WORD_NUMS[parts[1]];
  }
  return NaN;
}

export function formatDurationEnglish(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const parts = [];
  if (h > 0) parts.push(`${h} ${h === 1 ? 'hour' : 'hours'}`);
  if (m > 0) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`);
  if (s > 0 || parts.length === 0) parts.push(`${s} ${s === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

export function formatCountdownClock(remainingMs) {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function cleanTimerLabel(raw) {
  return String(raw || '')
    .trim()
    .replace(/^(?:for|to|about|called|named|please|and|remind\s+me\s+to|remind\s+me\s+for)\s+/i, '')
    .replace(/\s+(?:timer|countdown|please|alarm|reminder)$/i, '')
    .replace(/^[,\s.:;!?-]+|[,\s.:;!?-]+$/g, '')
    .trim()
    .slice(0, 20);
}

/**
 * Parses natural English voice commands for countdown timers & Pomodoro:
 * - { action: 'cancel' }
 * - { action: 'query' }
 * - { action: 'start', durationSec, label, mode }
 */
export function parseTimerCommand(userText, { inCommandMode = false } = {}) {
  const text = String(userText || '').trim();
  if (!text) return null;

  // 1) Cancel timer / Pomodoro
  if (/\b(?:cancel|stop|clear|delete|remove|end|turn\s+off)\b.*\b(?:timer|countdown|pomodoro|focus)\b/i.test(text)) {
    return { action: 'cancel' };
  }

  // 2) Query remaining time
  if (
    /\b(?:how\s+much\s+time(?:\s+is)?\s+left|time\s+left|check\s+(?:the\s+)?(?:timer|countdown|pomodoro)|timer\s+status)\b/i.test(
      text
    )
  ) {
    return { action: 'query' };
  }

  // 3) Pomodoro / focus intent
  const isPomodoroIntent = /\b(?:pomodoro|focus\s+mode|start\s+focus(?:ing)?|focus\s+(?:for\s+)?(?:\d+|a|an|one|two|five|ten|fifteen|twenty|thirty|forty|fifty|half)|study\s+with\s+me)\b/i.test(
    text
  );

  // 4) Start timer intent
  const hasTimerIntent =
    isPomodoroIntent ||
    /\b(?:timer|countdown|count\s+down|remind\s+me\s+in|in\s+(?:\d+|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty|half)\s+(?:second|minute|hour))\b/i.test(
      text
    );
  if (!hasTimerIntent && !(inCommandMode && !/:|\b(?:am|pm|o'?clock)\b/i.test(text))) return null;

  let totalSec = 0;
  const consumedSpans = [];

  const wordNumPattern =
    '(?:\\d+(?:\\.\\d+)?|twenty[-\\s](?:one|two|three|four|five|six|seven|eight|nine)|thirty[-\\s](?:one|two|three|four|five|six|seven|eight|nine)|forty[-\\s](?:one|two|three|four|five|six|seven|eight|nine)|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty)';

  const markAndParse = (regex, calcFn) => {
    let m;
    while ((m = regex.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (consumedSpans.some(([s, e]) => start < e && end > s)) continue;
      const sec = calcFn(m);
      if (Number.isFinite(sec) && sec > 0) {
        totalSec += sec;
        consumedSpans.push([start, end]);
      }
    }
  };

  markAndParse(/\bhalf\s+an?\s+hour\b/gi, () => 1800);
  markAndParse(/\bhalf\s+a\s+minute\b/gi, () => 30);
  markAndParse(/\ba\s+quarter\s+(?:of\s+an\s+)?hour\b/gi, () => 900);
  markAndParse(
    new RegExp(`\\b(${wordNumPattern})\\s*(hours?|hrs?|hr|minutes?|mins?|min|seconds?|secs?|sec)\\b`, 'gi'),
    (m) => {
      const n = parseEnglishNumber(m[1]);
      if (!Number.isFinite(n) || n <= 0) return 0;
      const u = m[2].toLowerCase();
      if (u.startsWith('h')) return n * 3600;
      if (u.startsWith('m')) return n * 60;
      return n;
    }
  );

  totalSec = Math.round(totalSec);
  if (totalSec === 0 && isPomodoroIntent) {
    totalSec = 25 * 60;
  }
  if (totalSec < MIN_TIMER_SEC || totalSec > MAX_TIMER_SEC) return null;

  let label = '';
  const afterFor = text.match(/\b(?:remind\s+me\s+to|to)\s+(.+)$/i);
  if (afterFor && afterFor[1] && !/^(?:set|start|focus)\b/i.test(afterFor[1])) {
    label = cleanTimerLabel(afterFor[1]);
  } else if (consumedSpans.length > 0) {
    const maxEnd = Math.max(...consumedSpans.map(([, e]) => e));
    label = cleanTimerLabel(text.slice(maxEnd));
  }
  if (isPomodoroIntent && !label) {
    label = /\bstudy/i.test(text) ? 'Study Focus' : /\bwork/i.test(text) ? 'Work Focus' : 'Pomodoro';
  }

  return {
    action: 'start',
    durationSec: totalSec,
    label,
    mode: isPomodoroIntent ? 'pomodoro_focus' : 'normal',
  };
}

export function createTimerController({ onExpire, onCancel } = {}) {
  const chipEl = document.getElementById('timer-chip');
  const iconEl = chipEl ? chipEl.querySelector('.timer-chip-icon') : null;
  const labelEl = document.getElementById('timer-chip-label');
  const countdownEl = document.getElementById('timer-chip-countdown');
  const cancelBtn = document.getElementById('btn-cancel-timer');

  let activeTimer = null;
  let tickId = null;

  function saveState() {
    try {
      if (activeTimer) localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify(activeTimer));
      else localStorage.removeItem(TIMER_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }

  function loadPersistedState() {
    try {
      const raw = localStorage.getItem(TIMER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Number.isFinite(parsed.endAt)) return null;
      if (parsed.endAt <= Date.now() + 1000) {
        localStorage.removeItem(TIMER_STORAGE_KEY);
        return null;
      }
      return {
        endAt: Number(parsed.endAt),
        durationSec: Number(parsed.durationSec) || 60,
        label: String(parsed.label || '').slice(0, 20),
        mode: ['pomodoro_focus', 'pomodoro_break'].includes(parsed.mode) ? parsed.mode : 'normal',
      };
    } catch {
      return null;
    }
  }

  function syncParentRow() {
    const parent = chipEl?.parentElement;
    if (parent && parent.classList.contains('schedule-chips')) {
      const anyShown = Array.from(parent.children).some((node) => !node.hidden);
      parent.classList.toggle('is-empty', !anyShown);
    }
  }

  function render() {
    if (!chipEl) return;
    if (!activeTimer) {
      chipEl.hidden = true;
      syncParentRow();
      return;
    }
    const remMs = Math.max(0, activeTimer.endAt - Date.now());
    if (iconEl) {
      iconEl.textContent =
        activeTimer.mode === 'pomodoro_focus' ? '🍅' : activeTimer.mode === 'pomodoro_break' ? '☕' : '⏱️';
    }
    if (labelEl) {
      const defaultTitle =
        activeTimer.mode === 'pomodoro_focus' ? 'Focus' : activeTimer.mode === 'pomodoro_break' ? 'Break' : 'Timer';
      labelEl.textContent = activeTimer.label ? `${activeTimer.label} ·` : `${defaultTitle} ·`;
    }
    if (countdownEl) countdownEl.textContent = formatCountdownClock(remMs);
    chipEl.hidden = false;
    syncParentRow();
  }

  function stopTick() {
    if (tickId) {
      clearInterval(tickId);
      tickId = null;
    }
  }

  function tick() {
    if (!activeTimer) {
      stopTick();
      render();
      return;
    }
    if (activeTimer.endAt - Date.now() <= 0) {
      const expired = { ...activeTimer };
      activeTimer = null;
      stopTick();
      saveState();
      render();
      if (typeof onExpire === 'function') onExpire(expired);
      return;
    }
    render();
  }

  function start(durationSec, label = '', { mode = 'normal' } = {}) {
    const sec = Math.max(MIN_TIMER_SEC, Math.min(MAX_TIMER_SEC, Math.round(Number(durationSec) || 60)));
    activeTimer = {
      endAt: Date.now() + sec * 1000,
      durationSec: sec,
      label: String(label || '').trim().slice(0, 20),
      mode: ['pomodoro_focus', 'pomodoro_break'].includes(mode) ? mode : 'normal',
    };
    saveState();
    stopTick();
    render();
    tickId = window.setInterval(tick, 500);
    return { ...activeTimer };
  }

  function cancel({ silent = false } = {}) {
    if (!activeTimer) return false;
    const prev = { ...activeTimer };
    activeTimer = null;
    stopTick();
    saveState();
    render();
    if (!silent && typeof onCancel === 'function') onCancel(prev);
    return true;
  }

  function getStatus() {
    if (!activeTimer) return null;
    return {
      ...activeTimer,
      remainingSec: Math.max(0, Math.ceil((activeTimer.endAt - Date.now()) / 1000)),
    };
  }

  function restore() {
    const saved = loadPersistedState();
    if (saved) {
      activeTimer = saved;
      stopTick();
      render();
      tickId = window.setInterval(tick, 500);
    } else {
      render();
    }
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cancel({ silent: false });
    });
  }

  return { start, cancel, restore, getStatus, isRunning: () => Boolean(activeTimer) };
}
