import { getSiliconFlowBaseUrl, getSiliconFlowKey, resolveSttMode } from './config.js';

const TARGET_SAMPLE_RATE = 16000;
const MAX_UTTERANCE_SEC = 9;
const MAX_WEBSPEECH_UTTERANCE_MS = 8500;
const FINAL_FLUSH_DELAY_MS = 320;
const MIN_UTTERANCE_SEC = 0.42;
const PREROLL_CHUNKS = 8;
const STT_TIMEOUT_MS = 15000;
const POST_TTS_COOLDOWN_MS = 480;
const DUPLICATE_TRANSCRIPT_WINDOW_MS = 2500;
const COMMAND_MODE_DURATION_MS = 10500;

const RE_COMMAND_MODE = /\b(?:enter\s+|open\s+|start\s+|switch\s+to\s+)?(?:command|function|tool)\s+mode\b/i;
const RE_COMMAND_MODE_LEADING = /^(?:please\s+)?(?:enter\s+|open\s+|start\s+|switch\s+to\s+)?(?:command|function|tool)\s+mode\b/i;
const RE_COMMAND_EXIT = /^(?:exit|cancel|never\s*mind|nevermind|stop|quit|back\s+to\s+chat|exit\s+command\s+mode)[,.!?\s~]*$/i;

function fetchWithTimeout(url, options = {}, timeoutMs = STT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .catch((err) => {
      if (err && err.name === 'AbortError') throw new Error('Cloud STT request timed out');
      throw err;
    })
    .finally(() => clearTimeout(timer));
}

function downsampleTo16k(float32Buffer, inputSampleRate) {
  if (inputSampleRate === TARGET_SAMPLE_RATE) return float32Buffer.slice(0);
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const newLength = Math.max(1, Math.round(float32Buffer.length / ratio));
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(float32Buffer.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += float32Buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function encodeWavBlob(chunks, sampleRate = TARGET_SAMPLE_RATE) {
  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  const buffer = new ArrayBuffer(44 + totalLength * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalLength * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalLength * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}

function sanitizeTranscript(raw) {
  return String(raw || '')
    .replace(/<\|[^|]+\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const RE_HOT_DISMISS =
  /^(?:thanks|thank\s+you|that'?s\s+all|all\s+good|i'?m\s+good|bye|goodbye|see\s+you|never\s*mind|stop\s+listening|rest\s+now|quiet)(?:[,\s]+(?:thanks|thank\s+you|bye|goodbye))?[,.!?\s~]*$/i;

export function getEffectiveWakeWords(cfg) {
  const manual = String(cfg?.wakeWords || '')
    .split(/[,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const name = String(cfg?.name || 'Airi').trim();
  const list = [...manual];
  if (name && !list.some((w) => w.toLowerCase() === name.toLowerCase())) {
    list.unshift(name);
  }
  // Common English WebSpeech phonetic variants for default name "Airi"
  if (name.toLowerCase() === 'airi') {
    for (const alias of ['airy', 'eri', 'eerie', 'ellie']) {
      if (!list.some((w) => w.toLowerCase() === alias)) list.push(alias);
    }
  }
  return list;
}

export function evaluateWakeGate(rawText, cfg, { hotUntil = 0, now = Date.now() } = {}) {
  const cleaned = sanitizeTranscript(rawText);
  const meaningful = cleaned.replace(/[,.!?\s~…]/g, '');
  if (meaningful.length < 2) {
    return { accepted: false, text: '', wokeOnly: false, enteredHot: false, exitedHot: false };
  }

  const listenMode = cfg?.listenMode || 'free';
  if (listenMode === 'free') {
    return { accepted: true, text: cleaned, wokeOnly: false, enteredHot: false, exitedHot: false };
  }

  const wakeList = getEffectiveWakeWords(cfg);
  const lower = cleaned.toLowerCase();
  for (const w of wakeList) {
    const idx = lower.indexOf(w.toLowerCase());
    if (idx !== -1) {
      const stripped = cleaned
        .slice(idx + w.length)
        .replace(/^[,.\-!?\s~]+/, '')
        .trim();
      const strippedMeaningful = stripped.replace(/[,.!?\s~…]/g, '');
      const enteredHot = listenMode === 'wake_hot';
      if (strippedMeaningful.length >= 2) {
        return { accepted: true, text: stripped, wokeOnly: false, enteredHot, exitedHot: false };
      }
      return { accepted: true, text: '', wokeOnly: true, enteredHot, exitedHot: false };
    }
  }

  if (listenMode === 'wake_hot' && now < hotUntil) {
    if (RE_HOT_DISMISS.test(cleaned)) {
      return { accepted: false, text: '', wokeOnly: false, enteredHot: false, exitedHot: true };
    }
    return { accepted: true, text: cleaned, wokeOnly: false, enteredHot: true, exitedHot: false };
  }

  return { accepted: false, text: '', wokeOnly: false, enteredHot: false, exitedHot: false };
}

export function detectCommandModeTrigger(rawText, cfg, { hotUntil = 0, now = Date.now() } = {}) {
  const cleaned = sanitizeTranscript(rawText);
  if (!cleaned || !RE_COMMAND_MODE.test(cleaned)) return null;

  const listenMode = cfg?.listenMode || 'free';
  const wakeList = getEffectiveWakeWords(cfg);
  const lower = cleaned.toLowerCase();
  const hasWakeWord = wakeList.some((w) => lower.includes(w.toLowerCase()));
  const isLeadingTrigger = RE_COMMAND_MODE_LEADING.test(cleaned);

  if (!hasWakeWord) {
    if (listenMode !== 'free' && !(listenMode === 'wake_hot' && now < hotUntil)) return null;
    if (!isLeadingTrigger) return null;
  }

  const m = cleaned.match(RE_COMMAND_MODE);
  const tail = m ? cleaned.slice(m.index + m[0].length).replace(/^[,.\-!?\s~]+/, '').trim() : '';
  const tailMeaningful = tail.replace(/[,.!?\s~…]/g, '');

  return {
    matched: true,
    inlineCommand: tailMeaningful.length >= 2 ? tail : '',
  };
}

export function mergeFinalTranscriptChunk(pendingText, lastChunk, nextChunk) {
  const prev = String(pendingText || '').trim();
  const last = String(lastChunk || '').trim();
  const next = String(nextChunk || '').trim();
  if (!next) return { pending: prev, lastChunk: last, changed: false };
  if (next === last) return { pending: prev, lastChunk: last, changed: false };

  if (last && next.startsWith(last)) {
    const merged = prev.endsWith(last)
      ? `${prev.slice(0, prev.length - last.length)}${next}`.trim()
      : `${prev} ${next.slice(last.length)}`.trim();
    return { pending: merged, lastChunk: next, changed: true };
  }
  if (last && last.endsWith(next)) return { pending: prev, lastChunk: last, changed: false };
  return { pending: prev ? `${prev} ${next}` : next, lastChunk: next, changed: true };
}

export function createHandsFreeListener({
  onTranscript,
  onWakeOnly,
  onHotExit,
  onCommandModeEnter,
  onCommandInput,
  onCommandModeExit,
  onInterim,
  onLevel,
  onStatus,
  onError,
}) {
  let config = null;
  let active = false;
  let paused = false;
  let mode = 'webspeech';
  let hotStandbyUntil = 0;
  let pendingHotRefreshOnResume = false;
  let hotTickTimer = null;
  let commandModeUntil = 0;
  let pendingCommandArmOnResume = false;
  let commandTickTimer = null;

  let mediaStream = null;
  let audioCtx = null;
  let sourceNode = null;
  let processorNode = null;
  let silentGainNode = null;
  let preRoll = [];
  let speechChunks = [];
  let isCapturing = false;
  let speechStartTs = 0;
  let lastVoiceTs = 0;
  let ambientFloor = 0.008;
  let transcribing = false;
  let resumeCooldownUntil = 0;
  let noiseBackoffUntil = 0;
  let consecutiveMaxEmptyCount = 0;
  let captureRmsSum = 0;
  let captureFrames = 0;

  let recognition = null;
  let restartTimer = null;
  let interimFlushTimer = null;
  let interimCommitTimer = null;
  let maxUtteranceTimer = null;
  let pendingFinalText = '';
  let latestInterimText = '';
  let lastObservedSpeech = '';
  let lastFinalChunk = '';
  let lastSubmittedText = '';
  let lastSubmittedAt = 0;

  const stopHotTick = () => { if (hotTickTimer) { clearInterval(hotTickTimer); hotTickTimer = null; } };
  const stopCommandTick = () => { if (commandTickTimer) { clearInterval(commandTickTimer); commandTickTimer = null; } };

  function isInCommandMode() {
    return pendingCommandArmOnResume || Date.now() < commandModeUntil;
  }

  function getIdleListeningLabel() {
    if (Date.now() < commandModeUntil) {
      const remSec = Math.min(10, Math.max(1, Math.ceil((commandModeUntil - Date.now()) / 1000)));
      return `🛠️ Command Mode (${remSec}s) · Say alarm, timer, or fortune`;
    }
    const listenMode = config?.listenMode || 'free';
    const wakeName = getEffectiveWakeWords(config)[0] || config?.name || 'Airi';
    if (listenMode === 'wake_strict') return `Standby · Say "${wakeName}" before speaking`;
    if (listenMode === 'wake_hot') {
      const remSec = Math.ceil((hotStandbyUntil - Date.now()) / 1000);
      if (remSec > 0) return `Hot Standby (${remSec}s) · Speak freely`;
      return `Standby · Say "${wakeName}" to start chatting`;
    }
    return mode === 'webspeech' ? 'Listening (Browser Voice) · Speak anytime' : 'Cloud Listening · Speak anytime';
  }

  function emitIdleStatus() {
    if (active && !paused && typeof onStatus === 'function') {
      onStatus('listening', getIdleListeningLabel());
    }
  }

  function startCommandCountdown() {
    commandModeUntil = Date.now() + COMMAND_MODE_DURATION_MS;
    pendingCommandArmOnResume = false;
    stopCommandTick();
    emitIdleStatus();
    commandTickTimer = setInterval(() => {
      if (!active) { stopCommandTick(); return; }
      if (paused) return;
      if (Date.now() >= commandModeUntil) {
        if (isCapturing || pendingFinalText || latestInterimText) {
          commandModeUntil = Date.now() + 2500;
          return;
        }
        commandModeUntil = 0;
        stopCommandTick();
        if (typeof onCommandModeExit === 'function') onCommandModeExit('timeout');
        emitIdleStatus();
      } else {
        emitIdleStatus();
      }
    }, 1000);
  }

  function armCommandMode() {
    if (paused) {
      pendingCommandArmOnResume = true;
      commandModeUntil = 0;
      stopCommandTick();
    } else {
      startCommandCountdown();
    }
  }

  function exitCommandMode() {
    commandModeUntil = 0;
    pendingCommandArmOnResume = false;
    stopCommandTick();
  }

  function activateHotStandby() {
    if ((config?.listenMode || 'free') !== 'wake_hot') return;
    const sec = Math.max(10, Math.min(90, Number(config?.hotStandbySec) || 25));
    hotStandbyUntil = Date.now() + sec * 1000;
    pendingHotRefreshOnResume = false;
    stopHotTick();
    emitIdleStatus();
    hotTickTimer = setInterval(() => {
      if (!active || (config?.listenMode || 'free') !== 'wake_hot') { stopHotTick(); return; }
      if (paused) return;
      if (Date.now() >= hotStandbyUntil) {
        hotStandbyUntil = 0;
        stopHotTick();
        emitIdleStatus();
      } else {
        emitIdleStatus();
      }
    }, 1000);
  }

  function clearHotStandby() {
    hotStandbyUntil = 0;
    pendingHotRefreshOnResume = false;
    stopHotTick();
  }

  async function dispatchRecognizedText(rawText) {
    const cleaned = sanitizeTranscript(rawText);
    const meaningful = cleaned.replace(/[,.!?\s~…]/g, '');
    if (meaningful.length < 2) {
      emitIdleStatus();
      return false;
    }

    if (Date.now() < commandModeUntil) {
      if (RE_COMMAND_EXIT.test(cleaned)) {
        exitCommandMode();
        if (typeof onCommandModeExit === 'function') onCommandModeExit('cancelled');
        emitIdleStatus();
        return true;
      }
      const now = Date.now();
      if (cleaned === lastSubmittedText && now - lastSubmittedAt < DUPLICATE_TRANSCRIPT_WINDOW_MS) {
        emitIdleStatus();
        return false;
      }
      lastSubmittedText = cleaned;
      lastSubmittedAt = now;
      exitCommandMode();
      if (typeof onCommandInput === 'function') await onCommandInput(cleaned);
      return true;
    }

    const cmdTrigger = detectCommandModeTrigger(cleaned, config, { hotUntil: hotStandbyUntil });
    if (cmdTrigger && cmdTrigger.matched) {
      const now = Date.now();
      if (cleaned === lastSubmittedText && now - lastSubmittedAt < DUPLICATE_TRANSCRIPT_WINDOW_MS) {
        emitIdleStatus();
        return false;
      }
      lastSubmittedText = cleaned;
      lastSubmittedAt = now;
      if (cmdTrigger.inlineCommand) {
        if (typeof onCommandInput === 'function') await onCommandInput(cmdTrigger.inlineCommand);
      } else if (typeof onCommandModeEnter === 'function') {
        await onCommandModeEnter();
      }
      return true;
    }

    const gate = evaluateWakeGate(rawText, config, { hotUntil: hotStandbyUntil });
    if (gate.exitedHot) {
      clearHotStandby();
      if (typeof onHotExit === 'function') onHotExit();
      emitIdleStatus();
      return false;
    }
    if (!gate.accepted) {
      emitIdleStatus();
      return false;
    }
    if (gate.enteredHot) {
      pendingHotRefreshOnResume = true;
      activateHotStandby();
    }
    if (gate.wokeOnly) {
      if (typeof onWakeOnly === 'function') await onWakeOnly();
      return true;
    }

    const now = Date.now();
    if (gate.text === lastSubmittedText && now - lastSubmittedAt < DUPLICATE_TRANSCRIPT_WINDOW_MS) {
      emitIdleStatus();
      return false;
    }
    lastSubmittedText = gate.text;
    lastSubmittedAt = now;
    if (typeof onTranscript === 'function') await onTranscript(gate.text);
    return true;
  }

  function cleanupVad() {
    for (const node of [processorNode, silentGainNode, sourceNode]) {
      if (!node) continue;
      try { if (node === processorNode) node.onaudioprocess = null; node.disconnect(); } catch {}
    }
    processorNode = null;
    silentGainNode = null;
    sourceNode = null;
    if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
    if (mediaStream) {
      for (const t of mediaStream.getTracks()) { try { t.stop(); } catch {} }
      mediaStream = null;
    }
    preRoll = [];
    speechChunks = [];
    isCapturing = false;
    captureRmsSum = 0;
    captureFrames = 0;
    consecutiveMaxEmptyCount = 0;
    resumeCooldownUntil = 0;
    noiseBackoffUntil = 0;
  }

  function clearWebSpeechCommitTimers() {
    if (interimFlushTimer) { clearTimeout(interimFlushTimer); interimFlushTimer = null; }
    if (interimCommitTimer) { clearTimeout(interimCommitTimer); interimCommitTimer = null; }
    if (maxUtteranceTimer) { clearTimeout(maxUtteranceTimer); maxUtteranceTimer = null; }
  }

  function cleanupWebSpeech() {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    clearWebSpeechCommitTimers();
    pendingFinalText = '';
    latestInterimText = '';
    lastObservedSpeech = '';
    lastFinalChunk = '';
    if (recognition) {
      try {
        recognition.onresult = null;
        recognition.onend = null;
        recognition.onerror = null;
        recognition.abort();
      } catch {}
      recognition = null;
    }
  }

  async function transcribeCloudWav(wavBlob) {
    const form = new FormData();
    form.append('file', wavBlob, 'speech.wav');
    const key = getSiliconFlowKey(config);
    if (!key) throw new Error('Missing SiliconFlow API Key');
    form.append('model', 'FunAudioLLM/SenseVoiceSmall');
    const res = await fetchWithTimeout(`${getSiliconFlowBaseUrl(config)}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
    if (!res.ok) {
      if (config.siliconflowRegion !== 'cn' && (res.status === 400 || res.status === 404)) {
        throw new Error('SenseVoice STT is CN-only; please use Browser Speech Recognition');
      }
      if (res.status === 402) throw new Error('SiliconFlow balance insufficient (402)');
      throw new Error(`Cloud STT failed (${res.status})`);
    }
    const data = await res.json();
    return data.text || '';
  }

  async function finishUtterance(hitMaxDuration = false) {
    const chunks = speechChunks;
    const avgRms = captureFrames > 0 ? captureRmsSum / captureFrames : 0;
    speechChunks = [];
    isCapturing = false;
    captureRmsSum = 0;
    captureFrames = 0;

    const totalSamples = chunks.reduce((acc, c) => acc + c.length, 0);
    if (totalSamples / TARGET_SAMPLE_RATE < MIN_UTTERANCE_SEC) {
      emitIdleStatus();
      return;
    }

    transcribing = true;
    if (typeof onStatus === 'function') onStatus('thinking', 'Transcribing voice...');
    try {
      const rawText = await transcribeCloudWav(encodeWavBlob(chunks, TARGET_SAMPLE_RATE));
      if (!active) return;
      const dispatched = await dispatchRecognizedText(rawText);
      if (dispatched) {
        consecutiveMaxEmptyCount = 0;
      } else {
        if (hitMaxDuration) {
          consecutiveMaxEmptyCount += 1;
          ambientFloor = Math.min(0.085, Math.max(ambientFloor * 1.35, avgRms * 0.85));
          if (consecutiveMaxEmptyCount >= 2) noiseBackoffUntil = performance.now() + 3000;
        }
        emitIdleStatus();
      }
    } catch (err) {
      if (!active) return;
      if (typeof onError === 'function') onError(`Speech recognition error: ${err.message || err}`);
      if (active && !paused && typeof onStatus === 'function') onStatus('listening', 'Listening (cloud STT recovered)');
    } finally {
      transcribing = false;
    }
  }

  async function startCloudVad() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone unavailable (HTTPS or localhost required)');
    }
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    sourceNode = audioCtx.createMediaStreamSource(mediaStream);
    processorNode = audioCtx.createScriptProcessor(2048, 1, 1);
    silentGainNode = audioCtx.createGain();
    silentGainNode.gain.value = 0;
    sourceNode.connect(processorNode);
    processorNode.connect(silentGainNode);
    silentGainNode.connect(audioCtx.destination);

    ambientFloor = 0.008;
    preRoll = [];
    speechChunks = [];
    isCapturing = false;
    captureRmsSum = 0;
    captureFrames = 0;
    consecutiveMaxEmptyCount = 0;
    resumeCooldownUntil = 0;
    noiseBackoffUntil = 0;

    processorNode.onaudioprocess = (event) => {
      if (!active) return;
      const input = event.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
      const rms = Math.sqrt(sumSq / input.length);
      const baseThreshold = Number(config.vadThreshold) || 0.035;
      const effectiveThreshold = Math.max(baseThreshold, ambientFloor * 2.4);
      const now = performance.now();
      const gated = paused || transcribing || now < resumeCooldownUntil || now < noiseBackoffUntil;

      if (typeof onLevel === 'function') onLevel(gated ? 0 : rms, effectiveThreshold);
      if (gated) {
        isCapturing = false;
        speechChunks = [];
        captureRmsSum = 0;
        captureFrames = 0;
        if (paused || now < resumeCooldownUntil) preRoll = [];
        return;
      }

      const downsampled = downsampleTo16k(input, audioCtx.sampleRate);
      if (!isCapturing) {
        ambientFloor = ambientFloor * 0.96 + Math.min(rms, baseThreshold) * 0.04;
        preRoll.push(downsampled);
        if (preRoll.length > PREROLL_CHUNKS) preRoll.shift();
        if (rms >= effectiveThreshold) {
          isCapturing = true;
          speechStartTs = now;
          lastVoiceTs = now;
          captureRmsSum = rms;
          captureFrames = 1;
          speechChunks = [...preRoll];
          preRoll = [];
          if (typeof onStatus === 'function') onStatus('capturing', 'Listening to you...');
        }
      } else {
        speechChunks.push(downsampled);
        captureRmsSum += rms;
        captureFrames += 1;
        if (rms >= effectiveThreshold * 0.72) lastVoiceTs = now;
        const silenceMs = (Number(config.vadSilenceSec) || 1.1) * 1000;
        const hitMaxDuration = now - speechStartTs >= MAX_UTTERANCE_SEC * 1000;
        if (now - lastVoiceTs >= silenceMs || hitMaxDuration) finishUtterance(hitMaxDuration);
      }
    };
    emitIdleStatus();
  }

  function startWebSpeechInstance() {
    if (!active || paused) return;
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      if (typeof onError === 'function') {
        onError('Web Speech API is not supported in this browser. Please use Chrome.');
      }
      return;
    }

    cleanupWebSpeech();
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    recognition = rec;

    const commitWebSpeechUtterance = async (recRef) => {
      if (recognition !== recRef || !active || paused) return;
      const combined = `${pendingFinalText} ${latestInterimText}`.replace(/\s+/g, ' ').trim();
      clearWebSpeechCommitTimers();
      pendingFinalText = '';
      latestInterimText = '';
      lastObservedSpeech = '';
      lastFinalChunk = '';
      if (typeof onLevel === 'function') onLevel(0, 0.035);
      cleanupWebSpeech();
      await dispatchRecognizedText(combined);
      if (active && !paused && !recognition) {
        emitIdleStatus();
        restartTimer = setTimeout(() => {
          if (active && !paused && !recognition) startWebSpeechInstance();
        }, 260);
      }
    };

    rec.onstart = () => { if (recognition === rec) emitIdleStatus(); };

    rec.onresult = (event) => {
      if (recognition !== rec || !active || paused) return;
      let interimText = '';
      let hadFinalUpdate = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = String(res[0]?.transcript || '').trim();
        if (!text) continue;
        if (res.isFinal) {
          const merged = mergeFinalTranscriptChunk(pendingFinalText, lastFinalChunk, text);
          pendingFinalText = merged.pending;
          lastFinalChunk = merged.lastChunk;
          if (merged.changed) hadFinalUpdate = true;
        } else {
          interimText = interimText ? `${interimText} ${text}` : text;
        }
      }
      latestInterimText = interimText;
      const combinedNow = `${pendingFinalText} ${latestInterimText}`.replace(/\s+/g, ' ').trim();
      if (!combinedNow) return;

      if (typeof onInterim === 'function') onInterim(combinedNow);
      if (typeof onLevel === 'function') onLevel(0.068, 0.035);
      if (typeof onStatus === 'function') onStatus('capturing', 'Listening to you...');

      if (!maxUtteranceTimer) {
        maxUtteranceTimer = setTimeout(() => commitWebSpeechUtterance(rec), MAX_WEBSPEECH_UTTERANCE_MS);
      }
      if (combinedNow !== lastObservedSpeech) {
        lastObservedSpeech = combinedNow;
        if (interimCommitTimer) clearTimeout(interimCommitTimer);
        const silenceMs = Math.max(600, Math.min(2500, Math.round((Number(config.vadSilenceSec) || 1.1) * 1000)));
        interimCommitTimer = setTimeout(() => commitWebSpeechUtterance(rec), silenceMs);
      }
      if (hadFinalUpdate && !latestInterimText) {
        if (interimFlushTimer) clearTimeout(interimFlushTimer);
        interimFlushTimer = setTimeout(() => commitWebSpeechUtterance(rec), FINAL_FLUSH_DELAY_MS);
      } else if (interimFlushTimer) {
        clearTimeout(interimFlushTimer);
        interimFlushTimer = null;
      }
    };

    rec.onerror = (event) => {
      if (recognition !== rec || !active || paused) return;
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        active = false;
        if (typeof onError === 'function') onError('Microphone permission denied. Please allow mic access in Chrome.');
        return;
      }
      if (event.error === 'network' && typeof onError === 'function') {
        onError('Browser speech recognition could not reach its server. Check your internet connection.');
      }
    };

    rec.onend = () => {
      if (recognition !== rec) return;
      if (active && !paused && (pendingFinalText || latestInterimText)) {
        commitWebSpeechUtterance(rec);
        return;
      }
      if (typeof onLevel === 'function') onLevel(0, 0.035);
      if (active && !paused) {
        restartTimer = setTimeout(() => {
          if (recognition === rec && active && !paused) startWebSpeechInstance();
        }, 380);
      }
    };

    try {
      rec.start();
    } catch {
      restartTimer = setTimeout(() => {
        if (active && !paused) startWebSpeechInstance();
      }, 650);
    }
  }

  async function start(cfg) {
    config = cfg;
    stop();
    active = true;
    paused = false;
    mode = resolveSttMode(cfg);
    if (mode === 'webspeech') startWebSpeechInstance();
    else {
      try { await startCloudVad(); }
      catch (err) { active = false; cleanupVad(); throw err; }
    }
  }

  function stop() {
    active = false;
    paused = false;
    clearHotStandby();
    exitCommandMode();
    cleanupVad();
    cleanupWebSpeech();
    if (typeof onLevel === 'function') onLevel(0, 0.035);
  }

  function setPaused(nextPaused) {
    if (!active) return;
    const prev = paused;
    paused = Boolean(nextPaused);
    if (prev === paused) return;

    if (!paused) {
      if (pendingCommandArmOnResume) startCommandCountdown();
      else if (pendingHotRefreshOnResume && (config?.listenMode || 'free') === 'wake_hot') activateHotStandby();
    }

    if (mode === 'webspeech') {
      if (paused) cleanupWebSpeech();
      else {
        emitIdleStatus();
        restartTimer = setTimeout(() => { if (active && !paused) startWebSpeechInstance(); }, 450);
      }
    } else {
      if (paused) {
        isCapturing = false;
        speechChunks = [];
        preRoll = [];
        captureRmsSum = 0;
        captureFrames = 0;
        if (typeof onLevel === 'function') onLevel(0, 0.035);
      } else {
        preRoll = [];
        resumeCooldownUntil = performance.now() + POST_TTS_COOLDOWN_MS;
        emitIdleStatus();
      }
    }
  }

  async function probeMicrophonePermission() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return { ok: false, reason: 'Microphone unavailable (requires HTTPS or localhost)' };
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      for (const track of stream.getTracks()) { try { track.stop(); } catch {} }
      return { ok: true, reason: '' };
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return { ok: false, reason: 'Microphone permission denied. Please allow mic access in Chrome.' };
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        return { ok: false, reason: 'No microphone device detected' };
      }
      return { ok: false, reason: err?.message || 'Unable to access microphone' };
    }
  }

  return {
    start,
    stop,
    setPaused,
    probeMicrophonePermission,
    getIdleListeningLabel,
    clearHotStandby,
    armCommandMode,
    exitCommandMode,
    isInCommandMode,
    isHotStandby: () => (config?.listenMode || 'free') === 'wake_hot' && Date.now() < hotStandbyUntil,
    isActive: () => active,
    isPaused: () => paused,
    getMode: () => mode,
    updateConfig: (cfg) => {
      config = cfg;
      if ((cfg?.listenMode || 'free') !== 'wake_hot') clearHotStandby();
      emitIdleStatus();
    },
  };
}
