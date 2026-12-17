import { formatSpokenClockPhrase } from './clock.js';
import { getPersonalityPreset } from './personalities.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const RE_MEMORY_CMD = /^(?:please\s+)?remember(?:\s+that)?\b/i;

// Tight English intent regexes with negative guards to avoid false triggers
const RE_TIME_EXPLICIT =
  /\b(?:what(?:'s|\s+is)\s+the\s+(?:current\s+)?time|what\s+time\s+is\s+it|tell\s+me\s+the\s+time|current\s+time|time\s+check)\b/i;
const RE_TIME_STANDALONE = /^(?:hey\s+)?(?:time|what\s+time(?:\s+is\s+it)?(?:\s+now)?)[?!.\s]*$/i;
const RE_TIME_EXCLUDE =
  /\b(?:tomorrow|yesterday|wake\s+up|get\s+up|sleep|bed|meeting|leave|work|alarm|remind|should\s+i|good\s+time|best\s+time)\b/i;

const RE_DATE_EXPLICIT =
  /\b(?:what(?:'s|\s+is)\s+(?:today'?s\s+)?date|what\s+day\s+(?:is\s+it|of\s+the\s+week)|which\s+day\s+is\s+today|date\s+today)\b/i;
const RE_DATE_STANDALONE = /^(?:today'?s\s+date|what\s+day\s+is\s+today|what\s+date\s+is\s+it)[?!.\s]*$/i;
const RE_DATE_EXCLUDE = /\b(?:tomorrow|yesterday|next\s+week|last\s+week|birthday|holiday|meeting|schedule)\b/i;

const RE_WEATHER_CORE =
  /\b(?:weather|forecast|raining|will\s+it\s+rain|going\s+to\s+rain|gonna\s+rain|rain\s+chance|umbrella|temperature\s+outside)\b/i;
const RE_WEATHER_TEMP =
  /\b(?:how\s+(?:hot|cold|warm)\s+is\s+it|what(?:'s|\s+is)\s+the\s+temp(?:erature)?(?:\s+(?:outside|today|now))?)\b/i;
const RE_WEATHER_EXCLUDE = /\b(?:fever|body\s+temp|air\s+condition|ac\s+temp|water\s+temp|oven)\b/i;

const RE_BATTERY = /\b(?:battery\s+(?:level|percent|percentage|left|status)|how\s+much\s+battery|low\s+battery)\b/i;

const DINO_BADGES = {
  time: '🦖 Dino Time Report',
  date: '🦖 Dino Date Report',
  weather: '🦖 Dino Weather Report',
  battery: '🦖 Dino Battery Check',
};

function formatLine(template, cfg) {
  return String(template || '')
    .replaceAll('{master}', cfg.masterName || 'Master')
    .replaceAll('{name}', cfg.name || 'Airi');
}

async function readBatteryFact(master) {
  if (!navigator || typeof navigator.getBattery !== 'function') return null;
  try {
    const bat = await Promise.race([
      navigator.getBattery(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 600)),
    ]);
    if (!bat || !Number.isFinite(bat.level)) return null;
    const pct = Math.round(bat.level * 100);
    const chargingText = bat.charging ? ' and charging nicely' : pct <= 20 ? ', running low soon' : '';
    return `Rawr! Reporting to ${master}, the tablet battery is at ${pct} percent${chargingText}!`;
  } catch {
    return null;
  }
}

function buildTimeFact(master, timeFormat) {
  return `Rawr! Reporting to ${master}, it is ${formatSpokenClockPhrase(new Date(), timeFormat)} right now!`;
}

function buildDateFact(master) {
  const now = new Date();
  return `Rawr! Reporting to ${master}, today is ${WEEKDAYS[now.getDay()]}, ${MONTHS[now.getMonth()]} ${now.getDate()}!`;
}

function buildWeatherFact(userText, master, snapshot) {
  if (!snapshot) return null;
  const city = snapshot.city || 'your area';

  if (/\btomorrow\b/i.test(userText) && snapshot.tomorrowText) {
    const range =
      Number.isFinite(snapshot.tomorrowMin) && Number.isFinite(snapshot.tomorrowMax)
        ? `, between ${snapshot.tomorrowMin} and ${snapshot.tomorrowMax} degrees`
        : '';
    const rain = Number.isFinite(snapshot.tomorrowRainMax)
      ? `, with a ${snapshot.tomorrowRainMax} percent chance of rain`
      : '';
    return `Rawr! Reporting to ${master}, tomorrow in ${city} looks ${snapshot.tomorrowText.toLowerCase()}${range}${rain}!`;
  }

  const feels = Number.isFinite(snapshot.feelsLike) ? `, feeling like ${snapshot.feelsLike} degrees` : '';
  const rainPart = Number.isFinite(snapshot.next3hRainProb)
    ? `, with a ${snapshot.next3hRainProb} percent rain chance over the next 3 hours`
    : '';
  return `Rawr! Reporting to ${master}, ${city} is ${snapshot.text.toLowerCase()} at ${snapshot.temp} degrees${feels}${rainPart}!`;
}

export async function detectDinoRelayTask(userText, cfg, { weatherSnapshot = null } = {}) {
  const text = String(userText || '').trim();
  if (!text || RE_MEMORY_CMD.test(text)) return null;

  const master = cfg.masterName || 'Master';
  const preset = getPersonalityPreset(cfg.personalityPreset);
  const callouts = preset.dinoCallouts || {};

  const wantsTime =
    !RE_TIME_EXCLUDE.test(text) && (RE_TIME_EXPLICIT.test(text) || RE_TIME_STANDALONE.test(text));
  const wantsDate =
    !RE_DATE_EXCLUDE.test(text) && (RE_DATE_EXPLICIT.test(text) || RE_DATE_STANDALONE.test(text));
  const wantsWeather =
    Boolean(weatherSnapshot) &&
    !RE_WEATHER_EXCLUDE.test(text) &&
    (RE_WEATHER_CORE.test(text) || RE_WEATHER_TEMP.test(text));
  const wantsBattery = RE_BATTERY.test(text);

  if (!wantsTime && !wantsDate && !wantsWeather && !wantsBattery) return null;

  if (wantsTime && wantsWeather) {
    const nowPhrase = formatSpokenClockPhrase(new Date(), cfg.timeFormat);
    const weatherBody = buildWeatherFact(text, master, weatherSnapshot).replace(/^Rawr!\s*Reporting to [^,]+,\s*/i, '');
    return {
      kind: 'weather',
      badge: DINO_BADGES.weather,
      calloutText: formatLine(callouts.weather || 'Hey Little Dino, check the time and weather for {master}!', cfg),
      calloutEmotion: 'happy',
      dinoSpeech: `Rawr! Reporting to ${master}, it is ${nowPhrase}, and ${weatherBody}`,
    };
  }

  if (wantsWeather) {
    const dinoSpeech = buildWeatherFact(text, master, weatherSnapshot);
    if (!dinoSpeech) return null;
    return {
      kind: 'weather',
      badge: DINO_BADGES.weather,
      calloutText: formatLine(callouts.weather || 'Hey Little Dino, check the weather outside for {master}!', cfg),
      calloutEmotion: 'happy',
      dinoSpeech,
    };
  }

  if (wantsTime) {
    return {
      kind: 'time',
      badge: DINO_BADGES.time,
      calloutText: formatLine(callouts.time || 'Hey Little Dino, {master} wants to know the time!', cfg),
      calloutEmotion: 'happy',
      dinoSpeech: buildTimeFact(master, cfg.timeFormat),
    };
  }

  if (wantsDate) {
    return {
      kind: 'date',
      badge: DINO_BADGES.date,
      calloutText: formatLine(callouts.date || "Hey Little Dino, tell {master} today's date!", cfg),
      calloutEmotion: 'happy',
      dinoSpeech: buildDateFact(master),
    };
  }

  if (wantsBattery) {
    const dinoSpeech = await readBatteryFact(master);
    if (!dinoSpeech) return null;
    return {
      kind: 'battery',
      badge: DINO_BADGES.battery,
      calloutText: formatLine(callouts.battery || 'Hey Little Dino, check the battery for {master}!', cfg),
      calloutEmotion: 'happy',
      dinoSpeech,
    };
  }

  return null;
}

export function getAllPersonalityDinoCallouts(cfg) {
  const preset = getPersonalityPreset(cfg.personalityPreset);
  const callouts = preset.dinoCallouts || {};
  return Object.values(callouts)
    .map((tpl) => ({ emotion: 'happy', text: formatLine(tpl, cfg) }))
    .filter((item) => item.text);
}
