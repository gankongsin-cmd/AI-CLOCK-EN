import { getSiliconFlowBaseUrl, getSiliconFlowKey } from './config.js';
import { getCosyVoiceEmotionPrompt } from './personalities.js';
import { buildTtsCacheKey, createTtsCache } from './tts-cache.js';
import { createAlarmAudioStore, isCustomAlarmTrackUrl, normalizeTrackUrl } from './alarm-audio-store.js';

const TTS_TIMEOUT_MS = 16000;
const CLOUD_QUOTA_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_CONCURRENT_TTS_FETCH = 1;
const TAIL_SILENCE_PAD_SEC = 0.18;

const BROWSER_EMOTION_PROSODY = {
  happy: { rateDelta: 0.05, pitchDelta: 0.07 },
  shy: { rateDelta: -0.04, pitchDelta: 0.05 },
  surprised: { rateDelta: 0.08, pitchDelta: 0.12 },
  thinking: { rateDelta: -0.06, pitchDelta: -0.02 },
  sleepy: { rateDelta: -0.15, pitchDelta: -0.08 },
  sad: { rateDelta: -0.1, pitchDelta: -0.06 },
  jealous: { rateDelta: -0.06, pitchDelta: -0.04 },
  normal: { rateDelta: 0, pitchDelta: 0 },
};

const TTS_STAGE_DIR_RE =
  /[（(][^）()]{0,24}(?:softly|whisper|giggle|laugh|smile|sigh|blush|wink|shyly|happily|sleepily|pout|teas|tone|voice|action|emotion|nod|head|cheerful|gentle|jealous)[^）()]{0,16}[）)]/gi;

function createHttpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function fetchWithTimeout(url, options = {}, timeoutMs = TTS_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .catch((err) => {
      if (err && err.name === 'AbortError') throw new Error('Cloud TTS request timed out');
      throw err;
    })
    .finally(() => clearTimeout(timer));
}

export function cleanTextForSpeech(text) {
  return String(text || '')
    .replace(/[\[【]remember[:：][^\]】]*(?:[\]】]|$)/gi, '')
    .replace(/<\|[^|>]+\|>/g, '')
    .replace(/\[[a-z_\s:-]{1,24}\]/gi, '')
    .replace(/【[^】]{1,20}】/g, '')
    .replace(/\*[^*]{1,24}\*/g, '')
    .replace(TTS_STAGE_DIR_RE, '')
    .replace(/[*_`~#<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveSiliconFlowModel(voiceId) {
  const v = String(voiceId || '').trim();
  if (v && !v.startsWith('speech:') && v.includes('/') && v.includes(':')) {
    return v.split(':')[0];
  }
  return 'FunAudioLLM/CosyVoice2-0.5B';
}

export function formatCosyVoiceInput(
  text,
  emotion = 'normal',
  modelName = '',
  personalityPreset = 'genki',
  { emotionPromptEnabled = true } = {}
) {
  const safeText = String(text || '').replace(/[~～]+$/g, '').trim();
  if (!/CosyVoice2/i.test(modelName) || !emotionPromptEnabled) return safeText;
  const prompt = getCosyVoiceEmotionPrompt(emotion, personalityPreset);
  if (!prompt) return safeText;
  return `${prompt}<|endofprompt|>${safeText}`;
}

export async function uploadSiliconFlowVoice({ file, customName, text, cfg }) {
  const apiKey = getSiliconFlowKey(cfg);
  if (!apiKey) throw new Error('Please enter your SiliconFlow API Key first');
  if (!file) throw new Error('Please choose a 5–15s reference audio file (MP3 / WAV / M4A)');
  if (file.size > 10 * 1024 * 1024) throw new Error('Reference audio must be under 10 MB');
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('Please enter the exact spoken transcript of the reference clip');

  const safeName =
    String(customName || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 32) || `airi_${Date.now().toString(36)}`;

  const form = new FormData();
  form.append('model', 'FunAudioLLM/CosyVoice2-0.5B');
  form.append('customName', safeName);
  form.append('text', cleanText);
  form.append('file', file, file.name || 'reference.mp3');

  const res = await fetchWithTimeout(
    `${getSiliconFlowBaseUrl(cfg)}/v1/uploads/audio/voice`,
    { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form },
    30000
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw createHttpError(`Voice clone upload failed (${res.status}) ${errText.slice(0, 100)}`, res.status);
  }
  const data = await res.json();
  if (!data?.uri) throw new Error('API did not return a voice URI');
  return { uri: data.uri, customName: safeName };
}

function scoreEnglishCuteVoice(voice) {
  const name = (voice.name || '').toLowerCase();
  const lang = (voice.lang || '').toLowerCase();
  if (!lang.startsWith('en') && !name.includes('english')) return -1;
  let score = 10;
  if (lang === 'en-us' || lang === 'en_us') score += 22;
  else if (lang === 'en-gb' || lang === 'en_gb') score += 16;
  if (name.includes('aria') || name.includes('jenny') || name.includes('ava')) score += 60;
  if (name.includes('emma') || name.includes('ana') || name.includes('samantha')) score += 52;
  if (name.includes('sonia') || name.includes('libby') || name.includes('zira')) score += 42;
  if (name.includes('google us english')) score += 40;
  if (name.includes('natural') || name.includes('online')) score += 20;
  if (name.includes('female')) score += 15;
  if (name.includes('david') || name.includes('mark') || name.includes('guy') || name.includes('male')) score -= 35;
  return score;
}

function pickBestEnglishVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  let best = null;
  let bestScore = -1;
  for (const v of voices) {
    const s = scoreEnglishCuteVoice(v);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  return best;
}

export function listBrowserVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const raw = window.speechSynthesis.getVoices() || [];
  const seen = new Set();
  const items = [];
  for (const v of raw) {
    const uri = String(v.voiceURI || v.name || '').trim();
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    const name = String(v.name || uri).trim();
    const lang = String(v.lang || '').trim();
    const score = scoreEnglishCuteVoice(v);
    const isEnglish = lang.toLowerCase().startsWith('en') || /\benglish\b/i.test(name);
    const localTag = v.localService ? 'Local' : 'Online';
    items.push({
      uri,
      name,
      lang,
      localService: Boolean(v.localService),
      isEnglish,
      score,
      label: `${name}${lang ? ` [${lang}]` : ''} · ${localTag}`,
    });
  }
  items.sort((a, b) => {
    if (a.isEnglish !== b.isEnglish) return a.isEnglish ? -1 : 1;
    if (a.isEnglish && b.isEnglish && a.score !== b.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });
  return items;
}

function resolveDinoBrowserVoice(preferredUri = '') {
  if (!('speechSynthesis' in window)) return null;
  const target = String(preferredUri || '').trim();
  if (target) {
    const voices = window.speechSynthesis.getVoices() || [];
    const exact = voices.find((v) => v.voiceURI === target || v.name === target);
    if (exact) return exact;
  }
  return pickBestEnglishVoice();
}

export function buildSiliconFlowTtsSpec(text, cfg, emotion = 'normal') {
  const effectiveVoice =
    cfg.ttsVoice === 'custom'
      ? (cfg.ttsCustomVoice || 'FunAudioLLM/CosyVoice2-0.5B:claire').trim()
      : cfg.ttsVoice || 'FunAudioLLM/CosyVoice2-0.5B:claire';

  const modelName = resolveSiliconFlowModel(effectiveVoice);
  const isCosy2 = /CosyVoice2/i.test(modelName);
  const styledInput = formatCosyVoiceInput(text, emotion, modelName, cfg.personalityPreset, {
    emotionPromptEnabled: cfg?.ttsEmotionPromptEnabled !== false,
  });
  const userSpeed = Math.min(1.4, Math.max(0.8, Number(cfg.ttsSpeed) || 1.0));
  const apiSpeed = isCosy2 ? 1.0 : userSpeed;
  const playbackRate = isCosy2 ? userSpeed : 1.0;
  const cacheKey = buildTtsCacheKey({ model: modelName, voice: effectiveVoice, speed: apiSpeed, input: styledInput });
  return { effectiveVoice, modelName, styledInput, speed: apiSpeed, playbackRate, cacheKey };
}

export function createAudioEngine({ cache, alarmStore, onDuckChange } = {}) {
  const ttsCache = cache || createTtsCache();
  const alarmAudioStore = alarmStore || createAlarmAudioStore();
  let audioCtx = null;
  let activeSource = null;
  let activeFinish = null;
  let activeChimeNodes = [];
  let activeChimeTimer = null;
  let activeChimeFinish = null;
  let activeAlarmAudio = null;
  let activeAlarmObjectUrl = null;
  let activeAlarmTimer = null;
  let activeAlarmFadeTimer = null;
  let activeAlarmFinish = null;
  let speakSeq = 0;
  let lipRafId = null;
  let simTimerId = null;
  let speechWatchdogId = null;
  let speechStartTimerId = null;
  let muted = false;
  let speaking = false;
  let duckCount = 0;
  let cloudTtsBlockedUntil = 0;
  let warmingFiller = false;
  const voicesChangedListeners = new Set();

  function notifyDuck(active) {
    const prev = duckCount > 0;
    duckCount = Math.max(0, duckCount + (active ? 1 : -1));
    const next = duckCount > 0;
    if (prev !== next && typeof onDuckChange === 'function') {
      try { onDuckChange(next); } catch {}
    }
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
    const notifyVoices = () => {
      const list = listBrowserVoices();
      for (const cb of voicesChangedListeners) {
        try { cb(list); } catch {}
      }
    };
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', notifyVoices);
    } else {
      window.speechSynthesis.onvoiceschanged = notifyVoices;
    }
  }

  async function unlock() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      if (!audioCtx) audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        try { await audioCtx.resume(); } catch {}
      }
    }
    if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
  }

  function stopChime() {
    if (activeChimeTimer) {
      clearTimeout(activeChimeTimer);
      activeChimeTimer = null;
    }
    for (const node of activeChimeNodes) {
      try { node.stop(); } catch {}
      try { node.disconnect(); } catch {}
    }
    activeChimeNodes = [];
    const finish = activeChimeFinish;
    activeChimeFinish = null;
    if (typeof finish === 'function') finish();
  }

  function stopCustomAlarm() {
    if (activeAlarmTimer) {
      clearTimeout(activeAlarmTimer);
      activeAlarmTimer = null;
    }
    if (activeAlarmFadeTimer) {
      clearInterval(activeAlarmFadeTimer);
      activeAlarmFadeTimer = null;
    }
    const el = activeAlarmAudio;
    activeAlarmAudio = null;
    if (el) {
      try {
        el.onended = null;
        el.onerror = null;
        el.pause();
        el.currentTime = 0;
      } catch {}
    }
    const objUrl = activeAlarmObjectUrl;
    activeAlarmObjectUrl = null;
    if (objUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(objUrl); } catch {}
    }
    const finish = activeAlarmFinish;
    activeAlarmFinish = null;
    if (typeof finish === 'function') finish();
  }

  function stopLipLoops(onMouth) {
    if (lipRafId) {
      cancelAnimationFrame(lipRafId);
      lipRafId = null;
    }
    if (simTimerId) {
      clearInterval(simTimerId);
      simTimerId = null;
    }
    if (speechWatchdogId) {
      clearTimeout(speechWatchdogId);
      speechWatchdogId = null;
    }
    if (speechStartTimerId) {
      clearTimeout(speechStartTimerId);
      speechStartTimerId = null;
    }
    if (typeof onMouth === 'function') onMouth(0);
  }

  function stop(onMouth) {
    speakSeq += 1;
    stopChime();
    stopCustomAlarm();
    stopLipLoops(onMouth);

    if (activeSource) {
      try {
        activeSource.onended = null;
        activeSource.stop();
        activeSource.disconnect();
      } catch {}
      activeSource = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
      } catch {}
    }
    const pendingFinish = activeFinish;
    activeFinish = null;
    speaking = false;
    if (typeof pendingFinish === 'function') pendingFinish();
  }

  async function fetchSiliconFlowTtsAudio(spec, cfg) {
    const apiKey = getSiliconFlowKey(cfg);
    if (!apiKey) return null;
    const res = await fetchWithTimeout(`${getSiliconFlowBaseUrl(cfg)}/v1/audio/speech`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: spec.modelName,
        input: spec.styledInput,
        voice: spec.effectiveVoice,
        response_format: 'mp3',
        sample_rate: 32000,
        stream: true,
        speed: spec.speed,
        gain: 0.0,
      }),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw createHttpError(`SiliconFlow TTS failed (${res.status}) ${errBody.slice(0, 80)}`, res.status);
    }
    return await res.arrayBuffer();
  }

  function handleCloudTtsFailure(err, onFallbackNotice) {
    console.warn('[TTS-EN] SiliconFlow TTS failed, falling back to browser voice:', err);
    const status = Number(err?.status) || 0;
    const msg = String(err?.message || '');
    const isQuota = status === 402 || /402|insufficient|quota|balance/i.test(msg);
    const isAuth = status === 401 || status === 403 || /401|403|invalid.*(key|token)|unauthorized/i.test(msg);

    let notice = 'Cloud TTS unavailable; using browser voice fallback';
    if (isQuota) {
      cloudTtsBlockedUntil = Date.now() + CLOUD_QUOTA_COOLDOWN_MS;
      notice = 'SiliconFlow balance low; switched to browser voice fallback';
    } else if (isAuth) {
      cloudTtsBlockedUntil = Date.now() + CLOUD_QUOTA_COOLDOWN_MS;
      notice = 'SiliconFlow API key invalid; switched to browser voice fallback';
    } else if (status === 429) {
      notice = 'Cloud TTS rate-limited; using browser voice briefly';
    }
    if (typeof onFallbackNotice === 'function') onFallbackNotice(notice);
  }

  async function playArrayBufferWithLipSync(arrayBuffer, onMouth, mySeq, playbackRate = 1.0) {
    await unlock();
    if (!audioCtx || mySeq !== speakSeq) return;
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    if (mySeq !== speakSeq) return;

    const rate = Math.min(1.4, Math.max(0.8, Number(playbackRate) || 1.0));
    const padSamples = Math.round(decoded.sampleRate * TAIL_SILENCE_PAD_SEC);
    const padded = audioCtx.createBuffer(decoded.numberOfChannels, decoded.length + padSamples, decoded.sampleRate);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      padded.getChannelData(ch).set(decoded.getChannelData(ch), 0);
    }

    const source = audioCtx.createBufferSource();
    source.buffer = padded;
    source.playbackRate.value = rate;

    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    const dataArray = new Uint8Array(analyser.fftSize);
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
    activeSource = source;

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (activeFinish === finish) activeFinish = null;
        if (activeSource === source) activeSource = null;
        stopLipLoops(onMouth);
        try { source.disconnect(); } catch {}
        try { analyser.disconnect(); } catch {}
        resolve();
      };
      activeFinish = finish;
      source.onended = finish;
      const updateLip = () => {
        if (settled || mySeq !== speakSeq) return;
        analyser.getByteTimeDomainData(dataArray);
        let sumSq = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const v = (dataArray[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / dataArray.length);
        if (typeof onMouth === 'function') onMouth(Math.min(1, Math.max(0, (rms - 0.015) * 4.5)));
        lipRafId = requestAnimationFrame(updateLip);
      };
      source.start(0);
      updateLip();
    });
  }

  function startBrowserUtteranceSafely(utter, isAborted) {
    if (!('speechSynthesis' in window)) return;
    const needsReset = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (needsReset) {
      try { window.speechSynthesis.cancel(); } catch {}
      speechStartTimerId = setTimeout(() => {
        speechStartTimerId = null;
        if (isAborted()) return;
        try { window.speechSynthesis.speak(utter); } catch {}
      }, 65);
    } else {
      try { window.speechSynthesis.speak(utter); } catch {}
    }
  }

  function speakBrowserCuteTts(text, cfg, onMouth, mySeq, emotion = 'normal') {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window) || mySeq !== speakSeq) {
        resolve();
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      const voice = pickBestEnglishVoice();
      utter.lang = voice?.lang || 'en-US';
      const prosody = BROWSER_EMOTION_PROSODY[emotion] || BROWSER_EMOTION_PROSODY.normal;
      utter.rate = Math.min(1.45, Math.max(0.75, (Number(cfg.ttsSpeed) || 1.0) + prosody.rateDelta));
      utter.pitch = Math.min(1.7, Math.max(0.85, (Number(cfg.ttsPitch) || 1.18) + prosody.pitchDelta));
      utter.volume = 1.0;
      if (voice) utter.voice = voice;

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (activeFinish === finish) activeFinish = null;
        stopLipLoops(onMouth);
        resolve();
      };
      activeFinish = finish;

      let phase = 0;
      const startSimLip = () => {
        if (settled) return;
        if (simTimerId) clearInterval(simTimerId);
        simTimerId = setInterval(() => {
          if (settled) return;
          phase += 0.65;
          const wave = 0.42 + 0.36 * Math.sin(phase) + 0.22 * Math.sin(phase * 2.3);
          if (typeof onMouth === 'function') onMouth(Math.max(0.08, Math.min(0.92, wave)));
        }, 65);
      };
      utter.onstart = startSimLip;
      utter.onend = finish;
      utter.onerror = finish;
      speechWatchdogId = setTimeout(finish, Math.max(3500, text.length * 140 + 2500));
      startSimLip();
      startBrowserUtteranceSafely(utter, () => settled || mySeq !== speakSeq);
    });
  }

  async function speak(
    rawText,
    cfg,
    { emotion = 'normal', onMouth, onStart, onEnd, onFallbackNotice, ignoreMute = false, bypassCooldown = false, cacheable = false } = {}
  ) {
    const text = cleanTextForSpeech(rawText);
    if (!text) return { source: 'none', sentInput: '' };
    stop(onMouth);
    if (muted && !ignoreMute) return { source: 'none', sentInput: '' };

    const mySeq = ++speakSeq;
    speaking = true;
    notifyDuck(true);
    if (typeof onStart === 'function') onStart();

    let source = 'none';
    let sentInput = text;

    try {
      let playedCloud = false;
      const inCooldown = !bypassCooldown && Date.now() < cloudTtsBlockedUntil;

      if (cfg.ttsProvider === 'siliconflow') {
        const spec = buildSiliconFlowTtsSpec(text, cfg, emotion);
        sentInput = spec.styledInput;

        if (cacheable && !bypassCooldown) {
          try {
            const cachedBuf = await ttsCache.get(spec.cacheKey);
            if (mySeq !== speakSeq) return { source: 'none', sentInput };
            if (cachedBuf && cachedBuf.byteLength > 256) {
              await playArrayBufferWithLipSync(cachedBuf, onMouth, mySeq, spec.playbackRate);
              playedCloud = true;
              source = 'cache';
            }
          } catch {}
        }

        if (!playedCloud && !inCooldown) {
          try {
            const buf = await fetchSiliconFlowTtsAudio(spec, cfg);
            if (mySeq !== speakSeq) return { source: 'none', sentInput };
            if (buf && buf.byteLength > 256) {
              cloudTtsBlockedUntil = 0;
              if (cacheable) ttsCache.set(spec.cacheKey, buf, { text }).catch(() => {});
              await playArrayBufferWithLipSync(buf, onMouth, mySeq, spec.playbackRate);
              playedCloud = true;
              source = 'siliconflow';
            }
          } catch (err) {
            handleCloudTtsFailure(err, onFallbackNotice);
          }
        }
      }

      if (!playedCloud && mySeq === speakSeq && (!muted || ignoreMute)) {
        sentInput = text;
        await speakBrowserCuteTts(text, cfg, onMouth, mySeq, emotion);
        source = 'browser';
      }
    } finally {
      notifyDuck(false);
      if (mySeq === speakSeq) {
        speaking = false;
        stopLipLoops(onMouth);
      }
      if (typeof onEnd === 'function') onEnd();
    }
    return { source, sentInput };
  }

  async function playChime(kind = 'hourly', { ignoreMute = false } = {}) {
    if (muted && !ignoreMute) return;
    await unlock();
    if (!audioCtx || (muted && !ignoreMute)) return;
    stopChime();

    const now = audioCtx.currentTime;
    let notes;
    let totalMs;
    if (kind === 'alarm') {
      notes = [
        { freq: 880, start: 0.0, dur: 0.24, gain: 0.16 },
        { freq: 1108.73, start: 0.16, dur: 0.24, gain: 0.16 },
        { freq: 1318.51, start: 0.32, dur: 0.34, gain: 0.18 },
        { freq: 880, start: 0.72, dur: 0.24, gain: 0.16 },
        { freq: 1108.73, start: 0.88, dur: 0.24, gain: 0.16 },
        { freq: 1318.51, start: 1.04, dur: 0.45, gain: 0.19 },
      ];
      totalMs = 1520;
    } else if (kind === 'fortune') {
      notes = [
        { freq: 440, start: 0.0, dur: 0.08, gain: 0.12 },
        { freq: 523.25, start: 0.1, dur: 0.08, gain: 0.12 },
        { freq: 440, start: 0.2, dur: 0.08, gain: 0.12 },
        { freq: 587.33, start: 0.3, dur: 0.09, gain: 0.13 },
        { freq: 783.99, start: 0.48, dur: 0.26, gain: 0.15 },
        { freq: 1046.5, start: 0.58, dur: 0.32, gain: 0.16 },
        { freq: 1318.51, start: 0.68, dur: 0.38, gain: 0.17 },
      ];
      totalMs = 1080;
    } else if (kind === 'pomodoro') {
      notes = [
        { freq: 523.25, start: 0.0, dur: 0.2, gain: 0.14 },
        { freq: 659.25, start: 0.14, dur: 0.2, gain: 0.15 },
        { freq: 783.99, start: 0.28, dur: 0.24, gain: 0.16 },
        { freq: 1046.5, start: 0.44, dur: 0.54, gain: 0.18 },
      ];
      totalMs = 1040;
    } else if (kind === 'timer') {
      notes = [
        { freq: 880, start: 0, dur: 0.38, gain: 0.14 },
        { freq: 1174.66, start: 0.18, dur: 0.42, gain: 0.14 },
        { freq: 1318.51, start: 0.36, dur: 0.55, gain: 0.16 },
      ];
      totalMs = 920;
    } else {
      notes = [
        { freq: 783.99, start: 0, dur: 0.42, gain: 0.11 },
        { freq: 1046.5, start: 0.22, dur: 0.56, gain: 0.13 },
      ];
      totalMs = 780;
    }

    const spawned = [];
    for (const n of notes) {
      try {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, now + n.start);
        g.gain.setValueAtTime(0.0001, now + n.start);
        g.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.025);
        g.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
        osc.connect(g);
        g.connect(audioCtx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.03);
        spawned.push(osc);
      } catch {}
    }
    activeChimeNodes = spawned;

    notifyDuck(true);
    try {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (activeChimeFinish === finish) activeChimeFinish = null;
          if (activeChimeTimer) {
            clearTimeout(activeChimeTimer);
            activeChimeTimer = null;
          }
          activeChimeNodes = [];
          resolve();
        };
        activeChimeFinish = finish;
        activeChimeTimer = setTimeout(finish, totalMs);
      });
    } finally {
      notifyDuck(false);
    }
  }

  async function playAlarmRingtone(
    cfg,
    { ignoreMute = false, url = '', maxSecOverride = null, fallbackChimeKind = 'alarm' } = {}
  ) {
    if (muted && !ignoreMute) return { source: 'none' };
    const targetUrl = normalizeTrackUrl(url || cfg?.alarmSound);
    if (!isCustomAlarmTrackUrl(targetUrl)) {
      await playChime(fallbackChimeKind, { ignoreMute });
      return { source: 'synth' };
    }

    stopChime();
    stopCustomAlarm();
    const mySeq = speakSeq;
    const rawSec = maxSecOverride !== null ? Number(maxSecOverride) : Number(cfg?.alarmRingSec);
    const maxSec = Number.isFinite(rawSec) ? Math.max(3, Math.min(60, Math.round(rawSec))) : 10;

    let resolved = { src: targetUrl, isObjectUrl: false, fromCache: false, url: targetUrl };
    try {
      const candidate = await alarmAudioStore.resolvePlayableSource(targetUrl, { warmInBackground: true });
      if (candidate?.src) resolved = candidate;
    } catch {}

    if (mySeq !== speakSeq || (muted && !ignoreMute)) {
      if (resolved.isObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(resolved.src); } catch {}
      }
      return { source: 'stopped' };
    }

    const el = new Audio(resolved.src);
    el.preload = 'auto';
    el.loop = false;
    try { el.volume = 0.15; } catch {}

    let loadOrPlayFailed = false;
    let cancelled = false;
    notifyDuck(true);

    try {
      activeAlarmAudio = el;
      activeAlarmObjectUrl = resolved.isObjectUrl ? resolved.src : null;

      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (activeAlarmFinish === finish) activeAlarmFinish = null;
          if (activeAlarmTimer) { clearTimeout(activeAlarmTimer); activeAlarmTimer = null; }
          if (activeAlarmFadeTimer) { clearInterval(activeAlarmFadeTimer); activeAlarmFadeTimer = null; }
          if (activeAlarmAudio === el) activeAlarmAudio = null;
          try { el.onended = null; el.onerror = null; el.pause(); el.currentTime = 0; } catch {}
          if (resolved.isObjectUrl) {
            if (activeAlarmObjectUrl === resolved.src) activeAlarmObjectUrl = null;
            if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
              try { URL.revokeObjectURL(resolved.src); } catch {}
            }
          }
          resolve();
        };
        activeAlarmFinish = finish;
        el.onended = () => finish();
        el.onerror = () => {
          if (mySeq === speakSeq) loadOrPlayFailed = true;
          finish();
        };

        const startFadeOut = () => {
          if (settled || activeAlarmAudio !== el) return;
          if (activeAlarmFadeTimer) { clearInterval(activeAlarmFadeTimer); activeAlarmFadeTimer = null; }
          const totalSteps = 17;
          const startVol = Number.isFinite(el.volume) ? el.volume : 1;
          let step = 0;
          activeAlarmFadeTimer = setInterval(() => {
            step += 1;
            try { el.volume = Math.max(0, Math.min(1, startVol * (1 - step / totalSteps))); } catch {}
            if (step >= totalSteps) finish();
          }, 50);
        };

        const startFadeInAndSchedule = () => {
          if (settled || activeAlarmAudio !== el) return;
          if (mySeq !== speakSeq || (muted && !ignoreMute)) {
            cancelled = true;
            finish();
            return;
          }
          let inStep = 0;
          activeAlarmFadeTimer = setInterval(() => {
            inStep += 1;
            try { el.volume = Math.min(1, 0.15 + (0.85 * inStep) / 7); } catch {}
            if (inStep >= 7 && activeAlarmFadeTimer) {
              clearInterval(activeAlarmFadeTimer);
              activeAlarmFadeTimer = null;
            }
          }, 50);
          activeAlarmTimer = setTimeout(startFadeOut, Math.max(500, Math.round((maxSec - 0.9) * 1000)));
        };

        let p;
        try { p = el.play(); } catch { loadOrPlayFailed = true; finish(); return; }
        if (p && typeof p.then === 'function') {
          p.then(startFadeInAndSchedule).catch(() => {
            if (mySeq !== speakSeq || (muted && !ignoreMute)) cancelled = true;
            else loadOrPlayFailed = true;
            finish();
          });
        } else {
          startFadeInAndSchedule();
        }
      });
    } finally {
      notifyDuck(false);
    }

    if (cancelled || mySeq !== speakSeq || (muted && !ignoreMute)) return { source: 'stopped' };
    if (loadOrPlayFailed) {
      await playChime(fallbackChimeKind, { ignoreMute });
      return { source: 'synth-fallback', url: targetUrl };
    }
    return { source: resolved.fromCache ? 'cached_file' : 'custom_file', url: targetUrl };
  }

  function speakDinoLocal(rawText, { cfg = null, onStart, onEnd, ignoreMute = false } = {}) {
    const text = cleanTextForSpeech(rawText);
    if (!text || (muted && !ignoreMute)) return Promise.resolve();

    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) {
        resolve();
        return;
      }
      stop();
      const mySeq = ++speakSeq;
      speaking = true;
      notifyDuck(true);
      if (typeof onStart === 'function') onStart();

      const rawSpeed = Number(cfg?.dinoSpeed);
      const rawPitch = Number(cfg?.dinoPitch);
      const utter = new SpeechSynthesisUtterance(text);
      const voice = resolveDinoBrowserVoice(cfg?.dinoVoiceUri);
      utter.lang = voice?.lang || 'en-US';
      utter.rate = Number.isFinite(rawSpeed) ? Math.min(1.6, Math.max(0.7, rawSpeed)) : 1.12;
      utter.pitch = Number.isFinite(rawPitch) ? Math.min(2.0, Math.max(0.7, rawPitch)) : 1.42;
      utter.volume = 1.0;
      if (voice) utter.voice = voice;

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        notifyDuck(false);
        if (activeFinish === finish) activeFinish = null;
        if (speechWatchdogId) { clearTimeout(speechWatchdogId); speechWatchdogId = null; }
        if (speechStartTimerId) { clearTimeout(speechStartTimerId); speechStartTimerId = null; }
        if (mySeq === speakSeq) speaking = false;
        if (typeof onEnd === 'function') onEnd();
        resolve();
      };
      activeFinish = finish;
      utter.onend = finish;
      utter.onerror = finish;
      speechWatchdogId = setTimeout(finish, Math.max(3000, text.length * 130 + 2200));
      startBrowserUtteranceSafely(utter, () => settled || mySeq !== speakSeq);
    });
  }

  async function speakCalloutInstant(rawText, cfg, { emotion = 'happy', onMouth } = {}) {
    const text = cleanTextForSpeech(rawText);
    if (!text || muted) return { source: 'none', needsWarmCache: false };

    stop(onMouth);
    const mySeq = ++speakSeq;
    speaking = true;
    notifyDuck(true);
    try {
      if (cfg.ttsProvider === 'siliconflow') {
        const spec = buildSiliconFlowTtsSpec(text, cfg, emotion);
        try {
          const cachedBuf = await ttsCache.get(spec.cacheKey);
          if (mySeq !== speakSeq) return { source: 'none', needsWarmCache: false };
          if (cachedBuf && cachedBuf.byteLength > 256) {
            await playArrayBufferWithLipSync(cachedBuf, onMouth, mySeq, spec.playbackRate);
            return { source: 'cache', needsWarmCache: false };
          }
        } catch {}
        if (mySeq === speakSeq && !muted) await speakBrowserCuteTts(text, cfg, onMouth, mySeq, emotion);
        return { source: 'browser-first', needsWarmCache: Boolean(getSiliconFlowKey(cfg)) };
      }
      if (mySeq === speakSeq && !muted) await speakBrowserCuteTts(text, cfg, onMouth, mySeq, emotion);
      return { source: 'browser', needsWarmCache: false };
    } finally {
      notifyDuck(false);
      if (mySeq === speakSeq) {
        speaking = false;
        stopLipLoops(onMouth);
      }
    }
  }

  function createSpeechPipeline(cfg, { onMouth, onFirstPlay, onFallbackNotice, startPaused = false } = {}) {
    let mySeq = 0;
    let released = !startPaused;
    let aborted = false;

    if (released) {
      stop(onMouth);
      mySeq = ++speakSeq;
    }

    const items = [];
    const fetchQueue = [];
    const traceSpoken = [];
    const traceSentInputs = [];
    const traceSources = [];
    let inFlightFetches = 0;
    let pumpPromise = null;
    let firstPlayFired = false;
    let noticeSent = false;
    let finishedInput = false;

    const isCancelled = () => aborted || (released && mySeq !== speakSeq);
    const emitFallbackOnce = (notice) => {
      if (noticeSent) return;
      noticeSent = true;
      if (typeof onFallbackNotice === 'function') onFallbackNotice(notice);
    };

    const runFetchQueue = () => {
      while (inFlightFetches < MAX_CONCURRENT_TTS_FETCH && fetchQueue.length > 0) {
        const job = fetchQueue.shift();
        inFlightFetches += 1;
        job().catch(() => {}).finally(() => {
          inFlightFetches -= 1;
          runFetchQueue();
        });
      }
    };

    const startPump = () => {
      if (!released || pumpPromise || isCancelled()) return;
      notifyDuck(true);
      pumpPromise = (async () => {
        try {
          while (items.length > 0 && !isCancelled()) {
            const item = items.shift();
            if (muted) continue;
            const resolved = await item.readyPromise;
            if (isCancelled() || muted) break;
            if (!firstPlayFired) {
              firstPlayFired = true;
              speaking = true;
              if (typeof onFirstPlay === 'function') onFirstPlay(item.isFiller);
            }
            if (resolved?.buffer && resolved.buffer.byteLength > 256) {
              try {
                await playArrayBufferWithLipSync(resolved.buffer, onMouth, mySeq, item.playbackRate || 1.0);
              } catch {
                if (!item.isFiller && !isCancelled() && !muted) {
                  await speakBrowserCuteTts(item.text, cfg, onMouth, mySeq, item.emotion);
                }
              }
            } else if (!item.isFiller && !isCancelled() && !muted) {
              await speakBrowserCuteTts(item.text, cfg, onMouth, mySeq, item.emotion);
            }
          }
        } finally {
          notifyDuck(false);
          pumpPromise = null;
          if (released && items.length > 0 && !isCancelled() && !muted) startPump();
          else if (released && finishedInput && mySeq === speakSeq) {
            speaking = false;
            stopLipLoops(onMouth);
          }
        }
      })();
    };

    function releasePlayback() {
      if (aborted || released) return;
      released = true;
      stop(onMouth);
      mySeq = ++speakSeq;
      if (items.length > 0 && !muted) startPump();
    }

    async function tryEnqueueCachedFiller(fillerList = []) {
      if (muted || isCancelled() || cfg.ttsProvider !== 'siliconflow') return false;
      if (!Array.isArray(fillerList) || fillerList.length === 0) return false;
      const shuffled = [...fillerList].sort(() => Math.random() - 0.5);
      for (const f of shuffled) {
        const clean = cleanTextForSpeech(f.text);
        if (!clean) continue;
        const spec = buildSiliconFlowTtsSpec(clean, cfg, f.emotion || 'normal');
        try {
          const cachedBuf = await ttsCache.get(spec.cacheKey);
          if (isCancelled() || muted || items.length > 0) return false;
          if (cachedBuf && cachedBuf.byteLength > 256) {
            items.unshift({
              text: clean,
              emotion: f.emotion || 'normal',
              playbackRate: spec.playbackRate,
              isFiller: true,
              readyPromise: Promise.resolve({ buffer: cachedBuf, source: 'cache' }),
            });
            startPump();
            return true;
          }
        } catch {}
      }
      return false;
    }

    function enqueue(rawSentence, emotion = 'normal') {
      const text = cleanTextForSpeech(rawSentence);
      if (!text || muted || isCancelled()) return;

      const useCloud =
        cfg.ttsProvider === 'siliconflow' && Boolean(getSiliconFlowKey(cfg)) && Date.now() >= cloudTtsBlockedUntil;

      if (!useCloud) {
        traceSpoken.push(text);
        traceSentInputs.push(text);
        traceSources.push('browser');
        items.push({ text, emotion, isFiller: false, readyPromise: Promise.resolve({ buffer: null, source: 'browser' }) });
        startPump();
        return;
      }

      const spec = buildSiliconFlowTtsSpec(text, cfg, emotion);
      traceSpoken.push(text);
      const sentIdx = traceSentInputs.push(spec.styledInput) - 1;
      const sourceIdx = traceSources.push('siliconflow') - 1;
      let resolveReady;
      const readyPromise = new Promise((res) => { resolveReady = res; });

      items.push({ text, emotion, playbackRate: spec.playbackRate, isFiller: false, readyPromise });
      startPump();

      fetchQueue.push(async () => {
        if (isCancelled() || muted || Date.now() < cloudTtsBlockedUntil) {
          traceSentInputs[sentIdx] = text;
          traceSources[sourceIdx] = 'browser';
          resolveReady({ buffer: null, source: 'browser' });
          return;
        }
        try {
          const buf = await fetchSiliconFlowTtsAudio(spec, cfg);
          if (buf && buf.byteLength > 256) {
            cloudTtsBlockedUntil = 0;
            traceSources[sourceIdx] = 'siliconflow';
            resolveReady({ buffer: buf, source: 'cloud' });
            return;
          }
          traceSentInputs[sentIdx] = text;
          traceSources[sourceIdx] = 'browser';
          resolveReady({ buffer: null, source: 'browser' });
        } catch (err) {
          if (!isCancelled()) handleCloudTtsFailure(err, emitFallbackOnce);
          traceSentInputs[sentIdx] = text;
          traceSources[sourceIdx] = 'browser';
          resolveReady({ buffer: null, source: 'browser' });
        }
      });
      runFetchQueue();
    }

    async function finish() {
      finishedInput = true;
      if (!released && !aborted) releasePlayback();
      while (pumpPromise || (items.length > 0 && !isCancelled() && !muted)) {
        if (!pumpPromise && items.length > 0) startPump();
        if (pumpPromise) await pumpPromise;
      }
      if (released && mySeq === speakSeq) {
        speaking = false;
        stopLipLoops(onMouth);
      }
    }

    return {
      tryEnqueueCachedFiller,
      enqueue,
      releasePlayback,
      finish,
      getTrace: () => ({
        spokenText: traceSpoken.join(' '),
        sentInput: traceSentInputs.join(' | '),
        ttsSource: Array.from(new Set(traceSources)).join('+'),
      }),
      abort: () => {
        aborted = true;
        if (released) stop(onMouth);
      },
    };
  }

  async function warmOneFillerClip(fillerList = [], cfg) {
    if (warmingFiller || cfg.ttsProvider !== 'siliconflow') return;
    if (!getSiliconFlowKey(cfg) || Date.now() < cloudTtsBlockedUntil) return;
    if (!Array.isArray(fillerList) || fillerList.length === 0) return;

    warmingFiller = true;
    try {
      for (const f of fillerList) {
        const clean = cleanTextForSpeech(f.text);
        if (!clean) continue;
        const spec = buildSiliconFlowTtsSpec(clean, cfg, f.emotion || 'normal');
        const existing = await ttsCache.get(spec.cacheKey);
        if (existing && existing.byteLength > 256) continue;
        const buf = await fetchSiliconFlowTtsAudio(spec, cfg);
        if (buf && buf.byteLength > 256) await ttsCache.set(spec.cacheKey, buf, { text: clean });
        break;
      }
    } catch {} finally {
      warmingFiller = false;
    }
  }

  return {
    unlock,
    playChime,
    playAlarmRingtone,
    stopCustomAlarm,
    isAlarmPlaying: () => Boolean(activeAlarmAudio),
    speak,
    speakDinoLocal,
    speakCalloutInstant,
    stop,
    createSpeechPipeline,
    warmOneFillerClip,
    getBrowserVoices: () => listBrowserVoices(),
    onVoicesChanged: (cb) => {
      if (typeof cb === 'function') voicesChangedListeners.add(cb);
      return () => voicesChangedListeners.delete(cb);
    },
    getCacheStats: () => ttsCache.getStats(),
    clearCache: () => ttsCache.clear(),
    resetCloudCooldown: () => { cloudTtsBlockedUntil = 0; },
    isCloudInCooldown: () => Date.now() < cloudTtsBlockedUntil,
    isSpeaking: () => speaking,
    isMuted: () => muted,
    setMuted: (v, onMouth) => {
      muted = Boolean(v);
      if (muted) stop(onMouth);
    },
  };
}
