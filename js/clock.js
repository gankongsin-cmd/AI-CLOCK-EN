import { getPersonalityPreset } from './personalities.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_MAP = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function getPeriodGreeting(hour, personalityPreset = 'genki') {
  const g = getPersonalityPreset(personalityPreset).greetings;
  if (hour < 5) return g.lateNight;
  if (hour < 9) return g.morning;
  if (hour < 12) return g.forenoon;
  if (hour < 14) return g.noon;
  if (hour < 18) return g.afternoon;
  if (hour < 22) return g.evening;
  return g.night;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getTodayMonthDay() {
  const now = new Date();
  return `${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function isBirthdayToday(birthdayStr) {
  const raw = String(birthdayStr || '').trim();
  if (!raw) return false;
  // Match full YYYY-MM-DD / YYYY/M/D first so "1990-05-20" never parses as "90-05"
  const fullMatch = raw.match(/(?:^|[^\d])\d{4}[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[^\d])/);
  if (fullMatch) {
    const month = Number(fullMatch[1]);
    const day = Number(fullMatch[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${pad2(month)}-${pad2(day)}` === getTodayMonthDay();
    }
  }
  const monthNameMatch = raw.match(/\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\b/i);
  if (monthNameMatch) {
    const month = MONTHS_MAP[monthNameMatch[1].toLowerCase()];
    const day = Number(monthNameMatch[2]);
    if (month && day >= 1 && day <= 31) {
      return `${pad2(month)}-${pad2(day)}` === getTodayMonthDay();
    }
  }
  const shortMatch = raw.match(/(?:^|[^\d])(\d{1,2})[-/.](\d{1,2})(?:$|[^\d])/);
  if (shortMatch) {
    const month = Number(shortMatch[1]);
    const day = Number(shortMatch[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${pad2(month)}-${pad2(day)}` === getTodayMonthDay();
    }
  }
  return false;
}

export function formatSpokenClockPhrase(date = new Date(), timeFormat = '12h') {
  const h = date.getHours();
  const m = date.getMinutes();
  const mm = pad2(m);
  if (timeFormat === '24h') {
    return `${pad2(h)}:${mm}`;
  }
  const h12 = h % 12 || 12;
  const ampm = h >= 12 ? 'PM' : 'AM';
  if (m === 0) return `${h12} o'clock ${ampm}`;
  return `${h12}:${mm} ${ampm}`;
}

export function getEnglishNowSummary(timeFormat = '12h') {
  const now = new Date();
  const y = now.getFullYear();
  const m = MONTHS_SHORT[now.getMonth()];
  const d = now.getDate();
  const w = WEEKDAYS[now.getDay()];
  const h = now.getHours();
  const mm = pad2(now.getMinutes());
  const timeStr =
    timeFormat === '24h' ? `${pad2(h)}:${mm}` : `${h % 12 || 12}:${mm} ${h >= 12 ? 'PM' : 'AM'}`;
  return `${w}, ${m} ${d}, ${y}, ${timeStr}`;
}

export function isWithinNightWindow(hour, startHour = 0, endHour = 7) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const s = ((Number(startHour) % 24) + 24) % 24;
  const e = ((Number(endHour) % 24) + 24) % 24;
  if (s === e) return false;
  if (s > e) return h >= s || h < e;
  return h >= s && h < e;
}

export function createClockController(initialFormat = '12h', { onMinuteChange, personalityPreset = 'genki' } = {}) {
  const elHours = document.getElementById('clock-hours');
  const elMinutes = document.getElementById('clock-minutes');
  const elSeconds = document.getElementById('clock-seconds');
  const elPeriod = document.getElementById('clock-period');
  const elTime = document.getElementById('clock-time');
  const elDate = document.getElementById('date-text');
  const elWeekday = document.getElementById('weekday-text');
  const elGreeting = document.getElementById('greeting-text');
  const elDriftBox = document.getElementById('clock-drift-box');

  let timeFormat = initialFormat === '24h' ? '24h' : '12h';
  let activePersonality = personalityPreset || 'genki';
  let lastMinuteKey = '';
  let running = false;
  let tickTimerId = null;
  let driftTimerId = null;
  let driftIndex = 0;

  const DRIFT_OFFSETS = [
    [0, 0],
    [3, 1],
    [2, -2],
    [-2, -1],
    [-3, 2],
    [0, 2],
  ];

  function tick() {
    const now = new Date();
    const h = now.getHours();
    const m = now.getMinutes();
    const s = now.getSeconds();

    const hh24 = pad2(h);
    const mm = pad2(m);
    const ss = pad2(s);

    if (timeFormat === '12h') {
      elHours.textContent = String(h % 12 || 12);
      if (elPeriod) {
        elPeriod.hidden = false;
        elPeriod.textContent = h >= 12 ? 'pm' : 'am';
      }
    } else {
      elHours.textContent = hh24;
      if (elPeriod) elPeriod.hidden = true;
    }

    elMinutes.textContent = mm;
    elSeconds.textContent = ss;

    const minuteKey = `${now.getMonth()}-${now.getDate()}-${h}-${m}`;
    if (minuteKey !== lastMinuteKey) {
      lastMinuteKey = minuteKey;
      elTime.setAttribute('datetime', `${hh24}:${mm}`);
      elDate.textContent = `${MONTHS_SHORT[now.getMonth()]} ${now.getDate()}`;
      elWeekday.textContent = WEEKDAYS[now.getDay()];
      elGreeting.textContent = getPeriodGreeting(h, activePersonality);
      if (typeof onMinuteChange === 'function') onMinuteChange(now);
    }
  }

  function setFormat(nextFormat) {
    timeFormat = nextFormat === '24h' ? '24h' : '12h';
    tick();
  }

  function setPersonality(nextPreset) {
    activePersonality = nextPreset || 'genki';
    elGreeting.textContent = getPeriodGreeting(new Date().getHours(), activePersonality);
  }

  function scheduleNextTick() {
    if (!running) return;
    const alignDelay = Math.max(20, 1000 - (Date.now() % 1000) + 5);
    tickTimerId = window.setTimeout(() => {
      if (!running) return;
      tick();
      scheduleNextTick();
    }, alignDelay);
  }

  function start() {
    stop();
    running = true;
    tick();
    scheduleNextTick();
    driftTimerId = window.setInterval(() => {
      driftIndex = (driftIndex + 1) % DRIFT_OFFSETS.length;
      const [dx, dy] = DRIFT_OFFSETS[driftIndex];
      if (elDriftBox) elDriftBox.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }, 180000);
  }

  function stop() {
    running = false;
    if (tickTimerId) {
      clearTimeout(tickTimerId);
      tickTimerId = null;
    }
    if (driftTimerId) {
      clearInterval(driftTimerId);
      driftTimerId = null;
    }
  }

  return { start, stop, setFormat, setPersonality };
}
