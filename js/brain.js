import {
  clearMemoryState,
  getDefaultLlmModel,
  getLlmApiKey,
  getLlmEndpoint,
  hasCloudLlm,
  loadMemoryState,
  saveMemoryState,
} from './config.js';
import { formatSpokenClockPhrase, getEnglishNowSummary, isBirthdayToday } from './clock.js';

const LLM_TIMEOUT_MS = 18000;
const CLOUD_QUOTA_COOLDOWN_MS = 10 * 60 * 1000;
const VALID_EMOTIONS = new Set(['happy', 'shy', 'surprised', 'thinking', 'sleepy', 'sad', 'jealous', 'normal']);

const STAGE_DIR_RE =
  /[（(][^）()]{0,24}(?:softly|whisper|giggle|laugh|smile|sigh|blush|wink|shyly|happily|sleepily|pout|teas|tone|voice|action|emotion|nod|head|cheerful|gentle|jealous)[^）()]{0,16}[）)]/gi;

function createHttpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function fetchWithTimeout(url, options = {}, timeoutMs = LLM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .catch((err) => {
      if (err && err.name === 'AbortError') throw new Error('Cloud LLM request timed out');
      throw err;
    })
    .finally(() => clearTimeout(timer));
}

export function stripSpokenArtifacts(raw) {
  return String(raw || '')
    .replace(/\[remember[:：][^\]]*(?:\]|$)/gi, '')
    .replace(/【remember[:：][^】]*(?:】|$)/gi, '')
    .replace(/<\|[^|>]+\|>/g, '')
    .replace(/\[[a-z_\s:-]{1,24}\]/gi, '')
    .replace(/【[^】]{1,20}】/g, '')
    .replace(/\*[^*]{1,24}\*/g, '')
    .replace(STAGE_DIR_RE, '')
    .replace(/[*_`#]/g, '')
    .replace(/^\s*(?:Reply|Response|Airi)\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseEmotionReply(rawText) {
  let working = String(rawText || '').trim();
  const newMemories = [];

  working = working
    .replace(/[\[【]remember[:：]\s*([^\]】]+)[\]】]/gi, (_, mem) => {
      const clean = String(mem || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (clean) newMemories.push(clean);
      return '';
    })
    .trim();

  const match = working.match(/^[\[【]\s*([a-z_]+)\s*[\]】]\s*/i);
  let emotion = 'normal';
  let text = working;

  if (match) {
    const tag = match[1].toLowerCase();
    if (VALID_EMOTIONS.has(tag)) emotion = tag;
    text = working.slice(match[0].length).trim();
  }

  text = stripSpokenArtifacts(text);
  return {
    emotion,
    text: text || "Mm-hmm, I'm right here listening!",
    newMemories,
  };
}

function formatTimeGapHint(lastTs) {
  if (!lastTs) return '';
  const diffMin = Math.floor((Date.now() - lastTs) / 60000);
  if (diffMin < 30) return '';
  if (diffMin < 120) return `About ${diffMin} minutes have passed since your last chat.`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `About ${diffHours} hours have passed since your last chat.`;
  return `About ${Math.round(diffHours / 24)} days have passed since your last chat.`;
}

function buildSystemPrompt(
  cfg,
  memoryState,
  weatherSummary = '',
  dinoContext = null,
  alarmContext = null,
  { bondSnapshot = null, ritualContext = null } = {}
) {
  const name = cfg.name || 'Airi';
  const master = cfg.masterName || 'Master';
  const parts = [];

  if (cfg.persona) parts.push(cfg.persona);
  parts.push(`Your name is ${name}. Address the user as "${master}". Always reply in natural spoken English.`);

  if (bondSnapshot && bondSnapshot.title) {
    const streakNote = bondSnapshot.streakDays > 1 ? `, ${bondSnapshot.streakDays}-day streak` : '';
    parts.push(
      `[Bond Level] Lv.${bondSnapshot.level} "${bondSnapshot.title}"${streakNote}. Tone guide: ${bondSnapshot.toneHint}`
    );
  }

  const now = new Date();
  const liveClockPhrase = formatSpokenClockPhrase(now, cfg.timeFormat);
  const live24h = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const liveNowSummary = getEnglishNowSummary(cfg.timeFormat);
  parts.push(`Current live time: ${liveNowSummary} (spoken: ${liveClockPhrase}, 24h: ${live24h}).`);

  if (weatherSummary) {
    parts.push(`[Local Live Weather]\n${weatherSummary}`);
  }

  if (ritualContext && ritualContext.kind === 'goodnight') {
    parts.push(
      `[Goodnight Sleep Ritual] ${master} is going to sleep and entering night sleep mode. Warmly wish them goodnight in a soft sleepy tone (if rain is forecast tomorrow, gently mention bringing an umbrella). Keep it 1–2 short sentences (under 26 words), starting with [sleepy].`
    );
  } else if (ritualContext && ritualContext.kind === 'morning') {
    parts.push(
      `[Morning Briefing] Little Dino just finished reading today's date and weather: "${ritualContext.dinoFact || ''}". Do not mechanically repeat the numbers; if mentioning the time, strictly match "${liveClockPhrase}". Cheerfully greet ${master} in character with a short encouraging line (under 26 words, with emotion tag).`
    );
  } else if (ritualContext && ritualContext.kind === 'fortune') {
    parts.push(
      `[Daily Fortune] Little Dino just drew today's fortune for ${master}: "${ritualContext.tier}", lucky item "${ritualContext.luckyItem}". Give a lively, playful interpretation and wish ${master} good luck in character (under 26 words, with emotion tag).`
    );
  } else if (ritualContext && ritualContext.kind === 'pomodoro') {
    parts.push(
      `[Pomodoro Complete] ${master} just completed a ${ritualContext.minutes || 25}-minute focus session! Praise ${master} enthusiastically in character and remind them to drink water and stretch during their 5-minute break (under 26 words, with emotion tag).`
    );
  } else if (alarmContext && alarmContext.timePhrase) {
    const taskPart = alarmContext.label ? ` for "${alarmContext.label}"` : '';
    parts.push(
      `[One-Time Alarm] ${master}'s alarm for ${alarmContext.timePhrase}${taskPart} just rang, and Little Dino already announced the time. Do not repeat the time mechanically and NEVER say a wrong time (current time is ${alarmContext.timePhrase}). Naturally wake or remind ${master} in character (under 24 words, starting with an emotion tag).`
    );
  } else if (dinoContext && dinoContext.factText) {
    parts.push(
      `[Dino Relay Follow-Up] You just asked your desk pet Little Dino to answer ${master}, and Little Dino already reported accurately: "${dinoContext.factText}". Do NOT repeat the exact numbers and NEVER contradict or invent a different time/temperature (live clock is strictly ${liveClockPhrase}). Add a natural, cute follow-up remark in character (12–24 words, starting with an emotion tag).`
    );
  }

  const gapHint = formatTimeGapHint(memoryState.updatedAt);
  if (gapHint) parts.push(gapHint);

  const masterLines = [];
  if (cfg.masterBirthday) {
    if (isBirthdayToday(cfg.masterBirthday)) {
      masterLines.push(`Today is ${master}'s birthday (${cfg.masterBirthday})! Give warm birthday wishes when natural.`);
    } else {
      masterLines.push(`${master}'s birthday: ${cfg.masterBirthday}`);
    }
  }
  if (cfg.masterBio) masterLines.push(`${master}'s profile & preferences: ${cfg.masterBio}`);
  if (masterLines.length > 0) parts.push(`[About ${master}]\n${masterLines.join('\n')}`);

  if (Array.isArray(cfg.fixedMemories) && cfg.fixedMemories.length > 0) {
    parts.push(`[Pinned Memories]\n${cfg.fixedMemories.map((m, idx) => `${idx + 1}. ${m}`).join('\n')}`);
  }
  if (memoryState.summary) {
    parts.push(`[Recent Conversation Summary]\n${memoryState.summary}`);
  }

  const formatRules = [
    'Formatting rules: Reply in natural, conversational English (1–2 brief sentences, under 28 words total, keep sentence 1 short for fast voice streaming). NEVER use Markdown, asterisks, emojis, or parenthetical stage directions like (softly) or *smiles*. Start with exactly ONE emotion tag: [happy], [shy], [surprised], [thinking], [sleepy], [sad], [jealous], or [normal].',
    `[AUTHORITATIVE LIVE CLOCK] The exact current time right now is ${liveNowSummary} (${liveClockPhrase} / ${live24h}). Any times mentioned in older chat history or summaries are outdated—never treat an earlier time as the current time!`,
  ];
  if (cfg.autoRemember) {
    formatRules.push(
      `If ${master} explicitly asks you to remember a lasting fact (likes, habits, pets, dates), append [remember:short memory] at the very end without speaking the tag aloud. Do not add it for casual chat.`
    );
  }
  parts.push(formatRules.join('\n'));
  return parts.filter(Boolean).join('\n\n');
}

function buildDemoReply(
  userText,
  cfg,
  weatherSnapshot = null,
  dinoContext = null,
  alarmContext = null,
  { ritualContext = null } = {}
) {
  const name = cfg.name || 'Airi';
  const master = cfg.masterName || 'Master';
  const now = new Date();
  const t = userText.trim();

  if (ritualContext?.kind === 'goodnight') {
    const rainHint =
      weatherSnapshot && Number.isFinite(weatherSnapshot.tomorrowRainMax) && weatherSnapshot.tomorrowRainMax >= 45
        ? 'Tomorrow might rain so keep an umbrella handy, '
        : '';
    return `[sleepy] Goodnight, ${master}. ${rainHint}I will close my eyes beside you and wake you right on time tomorrow!`;
  }
  if (ritualContext?.kind === 'morning') {
    return `[happy] Good morning, ${master}! Time for a bright fresh day—grab some warm water and ${name} will cheer you on!`;
  }
  if (ritualContext?.kind === 'fortune') {
    return `[happy] Ooh, ${master} drew ${ritualContext.tier}! Keep your ${ritualContext.luckyItem} close and today is gonna shine!`;
  }
  if (ritualContext?.kind === 'pomodoro') {
    return `[happy] Way to go, ${master}! You crushed ${ritualContext.minutes || 25} minutes of focus—grab water and stretch!`;
  }

  if (alarmContext?.timePhrase) {
    const taskPart = alarmContext.label ? `time for ${alarmContext.label}` : 'time to get moving';
    if (cfg.personalityPreset === 'yandere') return `[happy] ${master}, your alarm rang—${taskPart}! Don't keep me waiting!`;
    if (cfg.personalityPreset === 'tsundere') return `[surprised] Hey silly ${master}, alarm's ringing—${taskPart}, up and at 'em!`;
    if (cfg.personalityPreset === 'gentle') return `[happy] ${master}, it's time now—${taskPart}, take a calm deep breath.`;
    return `[happy] Rise and shine, ${master}! It's ${taskPart}, and ${name} is cheering for you!`;
  }

  if (dinoContext?.kind) {
    if (dinoContext.kind === 'weather') {
      const needUmbrella =
        weatherSnapshot &&
        (weatherSnapshot.isRain || (Number.isFinite(weatherSnapshot.next3hRainProb) && weatherSnapshot.next3hRainProb >= 40));
      return needUmbrella
        ? `[happy] Little Dino checked super fast! Better pack an umbrella if you head out, ${master}!`
        : `[happy] Nice report, Little Dino! Remember to stay hydrated today, ${master}!`;
    }
    if (dinoContext.kind === 'time') return `[happy] Spot on as always, Little Dino! Don't forget to rest your eyes, ${master}!`;
    if (dinoContext.kind === 'date') return `[happy] Hehe, Little Dino never misses a day! Let's make today awesome, ${master}!`;
    if (dinoContext.kind === 'battery') return `[shy] Little Dino's keeping an eye on our battery—plug me in if I get low, ${master}!`;
  }

  const remMatch = t.match(/^(?:please\s+)?remember(?:\s+that)?[:,\s]+(.+)$/i);
  if (remMatch && remMatch[1] && cfg.autoRemember) {
    const item = remMatch[1].replace(/[.!?]+$/, '').trim().slice(0, 80);
    if (item.length >= 2) {
      return `[happy] Got it, ${master}! I wrote "${item}" right into my memory notebook! [remember:${item}]`;
    }
  }

  if (weatherSnapshot && /\b(?:weather|rain|temperature|umbrella|forecast|hot|cold)\b/i.test(t)) {
    const s = weatherSnapshot;
    const rainTip = Number.isFinite(s.next3hRainProb) ? ` with a ${s.next3hRainProb}% rain chance` : '';
    return `[happy] Right now ${s.city} is ${s.text.toLowerCase()} at ${s.temp}°C${rainTip}!`;
  }

  if (isBirthdayToday(cfg.masterBirthday) && /\b(?:birthday|today)\b/i.test(t)) {
    return `[happy] Happy birthday, ${master}! ${name} wishes you the sweetest, brightest day ever!`;
  }
  if (/\b(?:time|date|day)\b/i.test(t)) {
    return `[happy] It's ${formatSpokenClockPhrase(now, cfg.timeFormat)} right now! Take good care of yourself, ${master}!`;
  }
  if (/\b(?:cute|love|sweet|pretty|adorable)\b/i.test(t)) {
    if (cfg.personalityPreset === 'yandere') return `[shy] Hehe, hearing ${master} say that makes me so happy... promise you'll only look at ${name}!`;
    if (cfg.personalityPreset === 'tsundere') return `[shy] Hmph, it's not like I tried to be cute for you or anything, silly ${master}!`;
    return `[shy] Aw, you're making me blush, ${master}! Hehe, I'll work even harder to cheer you up!`;
  }
  if (/\b(?:tired|exhausted|stressed|sad|hard\s+day)\b/i.test(t)) {
    return `[sad] Sending a big warm head pat, ${master}. Stretch out, grab some water, and ${name} is right here for you.`;
  }

  const samples = [
    `[happy] Loud and clear, ${master}! Add a DeepSeek or SiliconFlow API key in Settings whenever you're ready for full cloud chat!`,
    `[shy] Hehe, I heard you say "${t.slice(0, 24)}", ${master}! Connect a cloud brain in Settings so we can chat about anything!`,
    `[surprised] Yay, ${master} talked to me! How do my voice and lip-sync look on your desk?`,
  ];
  return samples[Math.floor(Math.random() * samples.length)];
}

async function callCloudLlm(messages, cfg, { temperature = 0.85, maxTokens = 160 } = {}) {
  const apiKey = getLlmApiKey(cfg);
  const endpoint = getLlmEndpoint(cfg);
  const model = (cfg.llmModel || '').trim() || getDefaultLlmModel(cfg.llmProvider, cfg.siliconflowRegion);
  const providerLabel = cfg.llmProvider === 'siliconflow' ? 'SiliconFlow' : 'DeepSeek';

  const res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream: false }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw createHttpError(`${providerLabel} chat failed (${res.status}) ${errBody.slice(0, 80)}`, res.status);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

async function callCloudLlmStream(messages, cfg, { temperature = 0.85, maxTokens = 160, onDelta } = {}) {
  const apiKey = getLlmApiKey(cfg);
  const endpoint = getLlmEndpoint(cfg);
  const model = (cfg.llmModel || '').trim() || getDefaultLlmModel(cfg.llmProvider, cfg.siliconflowRegion);
  const providerLabel = cfg.llmProvider === 'siliconflow' ? 'SiliconFlow' : 'DeepSeek';

  const controller = new AbortController();
  let timeoutId = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  const resetTimeout = () => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream: true }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw createHttpError(`${providerLabel} chat failed (${res.status}) ${errBody.slice(0, 80)}`, res.status);
    }

    if (!res.body || typeof res.body.getReader !== 'function') {
      const data = await res.json();
      const full = data.choices?.[0]?.message?.content || '';
      if (full && typeof onDelta === 'function') onDelta(full);
      return full;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let sseBuffer = '';
    let fullText = '';

    while (true) {
      const { value, done } = await reader.read();
      resetTimeout();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      let nlIdx;
      while ((nlIdx = sseBuffer.indexOf('\n')) !== -1) {
        const line = sseBuffer.slice(0, nlIdx).trim();
        sseBuffer = sseBuffer.slice(nlIdx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed.choices?.[0]?.delta?.content || '';
          if (delta) {
            fullText += delta;
            if (typeof onDelta === 'function') onDelta(delta);
          }
        } catch {}
      }
    }
    decoder.decode();
    return fullText;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Cloud LLM stream timed out');
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function findSentenceBreakIndex(text, isFirstSentence) {
  const strongMin = isFirstSentence ? 16 : 36;
  const softMin = isFirstSentence ? 22 : 54;
  const hardLimit = isFirstSentence ? 68 : 130;

  let strongIdx = -1;
  let softIdx = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const nextCh = text[i + 1] || '';
    const isSentenceEnd =
      (ch === '!' || ch === '?' || ch === '\n') ||
      (ch === '.' && (nextCh === '' || nextCh === ' ' || nextCh === '\n'));
    if (isSentenceEnd && i + 1 >= strongMin) {
      strongIdx = i + 1;
      break;
    }
    if ((ch === ',' || ch === ';' || ch === '—') && nextCh === ' ' && softIdx === -1 && i + 1 >= softMin) {
      softIdx = i + 1;
    }
  }
  if (strongIdx !== -1) return strongIdx;
  if (softIdx !== -1) return softIdx;
  if (text.length >= hardLimit) {
    const spaceBack = text.lastIndexOf(' ', hardLimit);
    return spaceBack > 12 ? spaceBack : hardLimit;
  }
  return -1;
}

function cleanSpokenChunk(str) {
  return stripSpokenArtifacts(str)
    .replace(/^[,;:.!?\s]+/, '')
    .trim();
}

export function createBrainController(initialCfg) {
  let memoryState = initialCfg?.persistContext ? loadMemoryState() : { history: [], summary: '', updatedAt: 0 };
  let summarizing = false;
  let cloudLlmBlockedUntil = 0;

  function persistIfEnabled(cfg) {
    if (cfg?.persistContext) saveMemoryState(memoryState);
  }

  function clearContext() {
    memoryState = { history: [], summary: '', updatedAt: 0 };
    clearMemoryState();
  }

  function setSummary(nextSummary, cfg) {
    memoryState.summary = String(nextSummary || '').trim().slice(0, 400);
    persistIfEnabled(cfg);
  }

  function syncPersistence(cfg) {
    const maxMsgs = (Number(cfg?.contextTurns) || 8) * 2;
    if (memoryState.history.length > maxMsgs) {
      memoryState.history = memoryState.history.slice(-maxMsgs);
    }
    if (cfg?.persistContext) saveMemoryState(memoryState);
    else clearMemoryState();
  }

  async function summarizeEvictedTurns(evictedMessages, cfg) {
    if (summarizing || !evictedMessages.length || !hasCloudLlm(cfg) || Date.now() < cloudLlmBlockedUntil) return;
    summarizing = true;
    try {
      const master = cfg.masterName || 'Master';
      const transcript = evictedMessages
        .map((m) => `${m.role === 'user' ? master : cfg.name || 'Airi'}: ${m.content.replace(/^\[[a-z_]+\]\s*/i, '')}`)
        .join('\n');
      const prompt = [
        'Merge the existing summary and recent dialogue into one concise English memory summary (under 80 words). Keep lasting facts, moods, and ongoing topics; omit transient clock times or temperatures. No bullets or preamble:',
        memoryState.summary ? `Existing summary: ${memoryState.summary}` : 'Existing summary: none',
        `Recent dialogue:\n${transcript}`,
      ].join('\n\n');
      const raw = await callCloudLlm(
        [
          { role: 'system', content: 'You are a concise conversation memory summarizer. Output only the summary text.' },
          { role: 'user', content: prompt },
        ],
        cfg,
        { temperature: 0.3, maxTokens: 160 }
      );
      const clean = String(raw || '').replace(/[*_`#]/g, '').trim().slice(0, 320);
      if (clean) {
        memoryState.summary = clean;
        persistIfEnabled(cfg);
      }
    } catch (err) {
      console.warn('[Brain-EN] Summary update skipped:', err);
    } finally {
      summarizing = false;
    }
  }

  function recordTurn(userContent, parsedReply, cfg) {
    const now = Date.now();
    const maxMsgs = (Number(cfg?.contextTurns) || 8) * 2;
    memoryState.history.push({ role: 'user', content: userContent, ts: now });
    memoryState.history.push({ role: 'assistant', content: `[${parsedReply.emotion}] ${parsedReply.text}`, ts: now });
    memoryState.updatedAt = now;

    let evicted = [];
    if (memoryState.history.length > maxMsgs) {
      evicted = memoryState.history.slice(0, memoryState.history.length - maxMsgs);
      memoryState.history = memoryState.history.slice(-maxMsgs);
    }
    persistIfEnabled(cfg);
    if (evicted.length > 0 && cfg?.autoSummarize && hasCloudLlm(cfg)) {
      summarizeEvictedTurns(evicted, cfg);
    }
  }

  function handleCloudError(err, cfg, onFallbackNotice) {
    console.warn('[Brain-EN] Cloud LLM failed, falling back to local demo:', err);
    const status = Number(err?.status) || 0;
    const msg = String(err?.message || '');
    const providerLabel = cfg.llmProvider === 'siliconflow' ? 'SiliconFlow' : 'DeepSeek';
    const isQuota = status === 402 || /402|insufficient|quota|balance/i.test(msg);
    const isAuth = status === 401 || status === 403 || /401|403|invalid.*(token|key)|unauthorized/i.test(msg);

    let notice = 'Cloud brain temporarily unavailable; switched to local demo reply';
    if (isQuota) {
      cloudLlmBlockedUntil = Date.now() + CLOUD_QUOTA_COOLDOWN_MS;
      notice = `${providerLabel} balance insufficient; switched to local demo reply`;
    } else if (isAuth) {
      cloudLlmBlockedUntil = Date.now() + CLOUD_QUOTA_COOLDOWN_MS;
      notice = `${providerLabel} API key invalid; switched to local demo reply`;
    } else if (status === 429) {
      notice = 'Cloud brain rate-limited; using local reply briefly';
    }
    if (typeof onFallbackNotice === 'function') onFallbackNotice(notice);
  }

  async function askStream(
    userText,
    cfg,
    {
      weatherSummary = '',
      weatherSnapshot = null,
      dinoContext = null,
      alarmContext = null,
      bondSnapshot = null,
      ritualContext = null,
      onEmotion,
      onSentence,
      onFallbackNotice,
    } = {}
  ) {
    const cleanInput = String(userText || '').trim();
    if (!cleanInput) return { emotion: 'normal', text: '', rawText: '', newMemories: [] };

    const inCooldown = Date.now() < cloudLlmBlockedUntil;
    if (!hasCloudLlm(cfg) || inCooldown) {
      await new Promise((r) => setTimeout(r, 120));
      const demoRaw = buildDemoReply(cleanInput, cfg, weatherSnapshot, dinoContext, alarmContext, { ritualContext });
      const parsed = parseEmotionReply(demoRaw);
      recordTurn(cleanInput, parsed, cfg);
      if (typeof onEmotion === 'function') onEmotion(parsed.emotion);
      if (typeof onSentence === 'function' && parsed.text) onSentence(parsed.text, parsed.emotion);
      return { ...parsed, rawText: demoRaw, fellBackToDemo: true };
    }

    const maxMsgs = (Number(cfg?.contextTurns) || 8) * 2;
    const systemContent = buildSystemPrompt(cfg, memoryState, weatherSummary, dinoContext, alarmContext, {
      bondSnapshot,
      ritualContext,
    });
    const nowMs = Date.now();
    const recentHistory = memoryState.history.slice(-maxMsgs).map((m) => {
      if (m.role === 'user' && m.ts && nowMs - m.ts >= 5 * 60 * 1000) {
        const d = new Date(m.ts);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return { role: 'user', content: `(Earlier at ${hh}:${mm}) ${m.content}` };
      }
      return { role: m.role, content: m.content };
    });
    const messages = [
      { role: 'system', content: systemContent },
      ...recentHistory,
      { role: 'user', content: cleanInput },
    ];

    let headerResolved = false;
    let headerBuf = '';
    let resolvedEmotion = 'normal';
    let textBuf = '';
    let streamedRaw = '';
    let emittedCount = 0;

    const flushAvailableSentences = (forceAll = false) => {
      textBuf = textBuf
        .replace(/[\[【]remember[:：][^\]】]+[\]】]/gi, '')
        .replace(/【[^】]{1,20}】/g, '')
        .replace(/\*[^*]{1,24}\*/g, '')
        .replace(STAGE_DIR_RE, '');

      while (true) {
        let holdIdx = -1;
        if (!forceAll) {
          for (const ch of ['[', '【', '（', '(', '*']) {
            const idx = textBuf.indexOf(ch);
            if (idx >= 0 && (holdIdx === -1 || idx < holdIdx)) {
              const closeMap = { '[': ']', '【': '】', '（': '）', '(': ')', '*': '*' };
              const closeIdx = textBuf.indexOf(closeMap[ch], idx + 1);
              if (closeIdx === -1 && textBuf.length - idx <= 28) holdIdx = idx;
            }
          }
        }
        const safeSlice = !forceAll && holdIdx >= 0 ? textBuf.slice(0, holdIdx) : textBuf;

        if (forceAll) {
          const finalPiece = cleanSpokenChunk(safeSlice);
          textBuf = '';
          if (finalPiece && typeof onSentence === 'function') {
            emittedCount += 1;
            onSentence(finalPiece, resolvedEmotion);
          }
          break;
        }

        const cutAt = findSentenceBreakIndex(safeSlice, emittedCount === 0);
        if (cutAt <= 0) break;

        const piece = cleanSpokenChunk(safeSlice.slice(0, cutAt));
        textBuf = textBuf.slice(cutAt);
        if (piece && typeof onSentence === 'function') {
          emittedCount += 1;
          onSentence(piece, resolvedEmotion);
        }
      }
    };

    try {
      const fullRaw = await callCloudLlmStream(messages, cfg, {
        temperature: 0.85,
        maxTokens: 160,
        onDelta: (delta) => {
          streamedRaw += delta;
          if (!headerResolved) {
            headerBuf += delta;
            const trimmedStart = headerBuf.trimStart();
            if (!trimmedStart) return;
            if (trimmedStart.startsWith('[') || trimmedStart.startsWith('【')) {
              const closeCh = trimmedStart.startsWith('【') ? '】' : ']';
              const closeIdx = trimmedStart.indexOf(closeCh);
              if (closeIdx !== -1) {
                const rawTag = trimmedStart.slice(1, closeIdx).toLowerCase().trim();
                if (VALID_EMOTIONS.has(rawTag)) resolvedEmotion = rawTag;
                headerResolved = true;
                textBuf += trimmedStart.slice(closeIdx + 1).trimStart();
                if (typeof onEmotion === 'function') onEmotion(resolvedEmotion);
                flushAvailableSentences(false);
              } else if (trimmedStart.length > 18) {
                headerResolved = true;
                textBuf += trimmedStart;
                if (typeof onEmotion === 'function') onEmotion(resolvedEmotion);
                flushAvailableSentences(false);
              }
            } else {
              headerResolved = true;
              textBuf += trimmedStart;
              if (typeof onEmotion === 'function') onEmotion(resolvedEmotion);
              flushAvailableSentences(false);
            }
          } else {
            textBuf += delta;
            flushAvailableSentences(false);
          }
        },
      });

      if (!headerResolved) {
        headerResolved = true;
        textBuf += headerBuf;
        if (typeof onEmotion === 'function') onEmotion(resolvedEmotion);
      }
      flushAvailableSentences(true);

      cloudLlmBlockedUntil = 0;
      const parsed = parseEmotionReply(fullRaw);
      recordTurn(cleanInput, parsed, cfg);
      return { ...parsed, rawText: fullRaw };
    } catch (err) {
      handleCloudError(err, cfg, onFallbackNotice);
      if (emittedCount > 0) {
        const partialRaw = streamedRaw || `[${resolvedEmotion}] ${textBuf}`;
        const partial = parseEmotionReply(partialRaw);
        if (!partial.emotion || partial.emotion === 'normal') partial.emotion = resolvedEmotion;
        recordTurn(cleanInput, partial, cfg);
        return { ...partial, rawText: partialRaw, partialError: err?.message || String(err) };
      }
      const demoRaw = buildDemoReply(cleanInput, cfg, weatherSnapshot, dinoContext, alarmContext, { ritualContext });
      const fallback = parseEmotionReply(demoRaw);
      recordTurn(cleanInput, fallback, cfg);
      if (typeof onEmotion === 'function') onEmotion(fallback.emotion);
      if (typeof onSentence === 'function' && fallback.text) onSentence(fallback.text, fallback.emotion);
      return { ...fallback, rawText: demoRaw, fellBackToDemo: true, fallbackReason: err?.message || '' };
    }
  }

  return {
    ask: (userText, cfg, opts = {}) => askStream(userText, cfg, opts),
    askStream,
    clearContext,
    resetHistory: clearContext,
    resetCloudCooldown: () => { cloudLlmBlockedUntil = 0; },
    isCloudInCooldown: () => Date.now() < cloudLlmBlockedUntil,
    setSummary,
    syncPersistence,
    getMemorySnapshot: () => ({
      turnCount: Math.floor(memoryState.history.length / 2),
      messageCount: memoryState.history.length,
      summary: memoryState.summary,
      updatedAt: memoryState.updatedAt,
    }),
  };
}
