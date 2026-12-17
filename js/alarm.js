// Lightweight English One-Time Alarm Parser & Controller
// Zero visual footprint when idle; persists in isolated English localStorage key.

import { formatSpokenClockPhrase } from './clock.js';
import { parseEnglishNumber } from './timer.js';

const ALARM_STORAGE_KEY = 'airi_desk_clock_en_alarm_v1';
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function cleanAlarmLabel(raw) {
  return String(raw || '')
    .trim()
    .replace(/^(?:for|to|about|wake\s+me\s+up|call\s+me|remind\s+me\s+to|remind\s+me|please|tomorrow|today|tonight|this\s+morning|this\s+evening|in\s+the\s+morning|in\s+the\s+afternoon|at\s+night)\s+/gi, '')
    .replace(/\s+(?:alarm|reminder|please|tomorrow|today|tonight)$/gi, '')
    .replace(/^[,\s.:;!?-]+|[,\s.:;!?-]+$/g, '')
    .trim()
    .slice(0, 20);
}

function formatAlarmTimeLabel(targetDate, timeFormat = '12h') {
  const h = targetDate.getHours();
  const m = targetDate.getMinutes();
  const pad = (n) => String(n).padStart(2, '0');
  if (timeFormat === '24h') return `${pad(h)}:${pad(m)}`;
  const h12 = h % 12 || 12;
  return `${h12}:${pad(m)} ${h >= 12 ? 'pm' : 'am'}`;
}

export function formatAlarmSpokenPhrase(targetDate, timeFormat = '12h', now = new Date()) {
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(targetDate) - startOfDay(now)) / 86400000);
  const dayPrefix =
    diffDays === 0
      ? 'today'
      : diffDays === 1
        ? 'tomorrow'
        : `${MONTHS_SHORT[targetDate.getMonth()]} ${targetDate.getDate()}`;
  return `${dayPrefix} at ${formatSpokenClockPhrase(targetDate, timeFormat)}`;
}

export function resolveNextAlarmDate({ hour, minute, period = '', dayOffset = null }, now = new Date()) {
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  const base = new Date(now.getTime());
  base.setSeconds(0, 0);
  const minFutureMs = now.getTime() + 10000;

  const buildCandidate = (offset, h24) => {
    const d = new Date(base.getTime());
    d.setDate(d.getDate() + offset);
    d.setHours(h24, minute, 0, 0);
    return d;
  };

  if (hour >= 13 || hour === 0 || period) {
    let h24 = hour;
    let extraMidnightDay = 0;

    if (period === 'midnight') {
      if (h24 === 12) {
        h24 = 0;
        if (dayOffset === null || dayOffset === 0) extraMidnightDay = 1;
      } else if (h24 >= 8 && h24 <= 11) {
        h24 += 12;
      }
    } else if (period === 'pm') {
      if (h24 >= 1 && h24 <= 11) h24 += 12;
    } else if (period === 'am') {
      if (h24 === 12) h24 = 0;
    } else if (period === 'noon') {
      if (h24 >= 1 && h24 <= 5) h24 += 12;
    }

    if (dayOffset !== null) {
      const target = buildCandidate(dayOffset + extraMidnightDay, h24);
      if (target.getTime() > minFutureMs) return target;
      return buildCandidate(dayOffset + extraMidnightDay + 1, h24);
    }

    const todayCand = buildCandidate(extraMidnightDay, h24);
    return todayCand.getTime() > minFutureMs ? todayCand : buildCandidate(extraMidnightDay + 1, h24);
  }

  const amHour = hour === 12 ? 0 : hour;
  const pmHour = hour === 12 ? 12 : hour + 12;

  if (dayOffset !== null && dayOffset > 0) {
    return buildCandidate(dayOffset, hour === 12 ? 12 : amHour);
  }

  const candidates = [
    buildCandidate(0, amHour),
    buildCandidate(0, pmHour),
    buildCandidate(1, amHour),
    buildCandidate(1, pmHour),
  ].sort((a, b) => a.getTime() - b.getTime());

  return candidates.find((c) => c.getTime() > minFutureMs) || candidates[candidates.length - 1];
}

export function detectSnoozeCommand(userText) {
  const t = String(userText || '').trim();
  if (!t || t.length > 36) return false;
  return /\b(?:snooze|(?:5|five)\s+more\s+minutes|sleep\s+(?:a\s+bit\s+)?more|give\s+me\s+(?:5|five)\s+minutes)\b/i.test(t);
}

/**
 * Parses natural English one-time alarm commands inside Command Mode:
 * - "wake me up at 6:30" / "set alarm for tomorrow at 7 am" / "3:15 pm meeting"
 * - "cancel alarm" / "check alarm"
 */
export function parseAlarmCommand(userText, now = new Date()) {
  const text = String(userText || '').trim();
  if (!text) return null;

  if (/\b(?:cancel|delete|clear|remove|turn\s+off|stop)\b.*\balarm\b/i.test(text)) {
    return { action: 'cancel' };
  }

  if (/\b(?:check|what(?:'s|\s+is)|show|any|do\s+i\s+have)\b.*\balarm\b|\balarm\s+status\b/i.test(text)) {
    return { action: 'query' };
  }

  let dayOffset = null;
  if (/\bday\s+after\s+tomorrow\b/i.test(text)) dayOffset = 2;
  else if (/\btomorrow\b/i.test(text)) dayOffset = 1;
  else if (/\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i.test(text)) dayOffset = 0;

  let period = '';
  if (/\b(?:midnight|late\s+night)\b/i.test(text)) period = 'midnight';
  else if (/\b(?:p\.?\s*m\.?|afternoon|evening|tonight|night)\b/i.test(text)) period = 'pm';
  else if (/\bnoon\b/i.test(text)) period = 'noon';
  else if (/\b(?:a\.?\s*m\.?|morning)\b/i.test(text)) period = 'am';

  let hour = NaN;
  let minute = 0;
  let matchEnd = -1;

  // 1) "6:30", "18:30", "6:30 pm"
  const colonMatch = text.match(/\b(\d{1,2})\s*:\s*(\d{2})(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?\b/i);
  if (colonMatch) {
    hour = Number(colonMatch[1]);
    minute = Number(colonMatch[2]);
    if (colonMatch[3]) {
      period = colonMatch[3].toLowerCase().startsWith('p') ? 'pm' : 'am';
    }
    matchEnd = colonMatch.index + colonMatch[0].length;
  } else {
    // 2) "half past 6", "quarter past 7", "quarter to 8"
    const halfPast = text.match(/\bhalf\s+past\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i);
    const quarterPast = text.match(/\bquarter\s+past\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i);
    const quarterTo = text.match(/\bquarter\s+to\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i);
    const explicitClock = text.match(
      /\b(?:at\s+|for\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s+(thirty|fifteen|forty[- ]?five|o'?clock))?(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))\b/i
    );
    const atSimple = text.match(
      /\b(?:at|for)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s+(thirty|fifteen|forty[- ]?five|o'?clock))?\b/i
    );

    if (halfPast) {
      hour = parseEnglishNumber(halfPast[1]);
      minute = 30;
      matchEnd = halfPast.index + halfPast[0].length;
    } else if (quarterPast) {
      hour = parseEnglishNumber(quarterPast[1]);
      minute = 15;
      matchEnd = quarterPast.index + quarterPast[0].length;
    } else if (quarterTo) {
      const targetH = parseEnglishNumber(quarterTo[1]);
      hour = targetH === 1 ? 12 : targetH - 1;
      minute = 45;
      matchEnd = quarterTo.index + quarterTo[0].length;
    } else if (explicitClock) {
      hour = parseEnglishNumber(explicitClock[1]);
      const minWord = (explicitClock[2] || '').toLowerCase();
      minute = minWord.includes('thirty') ? 30 : minWord.includes('fifteen') ? 15 : minWord.includes('forty') ? 45 : 0;
      period = explicitClock[3].toLowerCase().startsWith('p') ? 'pm' : 'am';
      matchEnd = explicitClock.index + explicitClock[0].length;
    } else if (atSimple && !/\b(?:second|minute|hour)s?\b/i.test(text.slice(atSimple.index))) {
      hour = parseEnglishNumber(atSimple[1]);
      const minWord = (atSimple[2] || '').toLowerCase();
      minute = minWord.includes('thirty') ? 30 : minWord.includes('fifteen') ? 15 : minWord.includes('forty') ? 45 : 0;
      matchEnd = atSimple.index + atSimple[0].length;
    }
  }

  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  const targetDate = resolveNextAlarmDate({ hour, minute, period, dayOffset }, now);
  if (!targetDate) return null;

  const tail = matchEnd >= 0 ? text.slice(matchEnd) : '';
  const label = cleanAlarmLabel(tail);

  return {
    action: 'set',
    targetAt: targetDate.getTime(),
    hour: targetDate.getHours(),
    minute: targetDate.getMinutes(),
    label,
  };
}

export function createAlarmController({ onTrigger, onCancel } = {}) {
  const chipEl = document.getElementById('alarm-chip');
  const timeEl = document.getElementById('alarm-chip-time');
  const labelEl = document.getElementById('alarm-chip-label');
  const cancelBtn = document.getElementById('btn-cancel-alarm');

  let activeAlarm = null;
  let timeFormat = '12h';
  let checkTimerId = null;

  function saveState() {
    try {
      if (activeAlarm) localStorage.setItem(ALARM_STORAGE_KEY, JSON.stringify(activeAlarm));
      else localStorage.removeItem(ALARM_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }

  function loadPersistedState() {
    try {
      const raw = localStorage.getItem(ALARM_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Number.isFinite(parsed.targetAt)) return null;
      if (parsed.targetAt <= Date.now() - 60000) {
        localStorage.removeItem(ALARM_STORAGE_KEY);
        return null;
      }
      return {
        targetAt: Number(parsed.targetAt),
        label: String(parsed.label || '').slice(0, 20),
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
    if (!activeAlarm) {
      chipEl.hidden = true;
      syncParentRow();
      return;
    }
    const targetDate = new Date(activeAlarm.targetAt);
    if (timeEl) timeEl.textContent = formatAlarmTimeLabel(targetDate, timeFormat);
    if (labelEl) {
      labelEl.textContent = activeAlarm.label ? `· ${activeAlarm.label}` : '';
      labelEl.hidden = !activeAlarm.label;
    }
    chipEl.hidden = false;
    syncParentRow();
  }

  function stopCheck() {
    if (checkTimerId) {
      clearInterval(checkTimerId);
      checkTimerId = null;
    }
  }

  function check() {
    if (!activeAlarm) {
      stopCheck();
      render();
      return;
    }
    if (Date.now() >= activeAlarm.targetAt) {
      const triggered = { ...activeAlarm };
      activeAlarm = null;
      stopCheck();
      saveState();
      render();
      if (typeof onTrigger === 'function') onTrigger(triggered);
    }
  }

  function setAlarm(targetAt, label = '') {
    const replacedPrevious = Boolean(activeAlarm);
    activeAlarm = {
      targetAt: Number(targetAt),
      label: String(label || '').trim().slice(0, 20),
    };
    saveState();
    stopCheck();
    render();
    checkTimerId = window.setInterval(check, 1000);
    return { ...activeAlarm, replacedPrevious };
  }

  function cancel({ silent = false } = {}) {
    if (!activeAlarm) return false;
    const prev = { ...activeAlarm };
    activeAlarm = null;
    stopCheck();
    saveState();
    render();
    if (!silent && typeof onCancel === 'function') onCancel(prev);
    return true;
  }

  function setFormat(nextFormat) {
    timeFormat = nextFormat === '24h' ? '24h' : '12h';
    render();
  }

  function restore(initialFormat = '12h') {
    timeFormat = initialFormat === '24h' ? '24h' : '12h';
    const saved = loadPersistedState();
    if (saved) {
      activeAlarm = saved;
      stopCheck();
      render();
      checkTimerId = window.setInterval(check, 1000);
      check();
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

  return {
    setAlarm,
    cancel,
    setFormat,
    restore,
    getStatus: () => (activeAlarm ? { ...activeAlarm } : null),
    hasAlarm: () => Boolean(activeAlarm),
  };
}
