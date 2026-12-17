// Ultra-Lightweight Procedural Ambient Soundscape (English voice commands, 0 MP3 downloads)

export function parseAmbientVoiceCommand(userText) {
  const t = String(userText || '').trim();
  if (!t || t.length > 48) return null;
  if (/\b(?:stop|turn\s+off|disable|mute|close)\b.*\b(?:white\s+noise|ambient|rain|fireplace|fire|cafe|soundscape)\b/i.test(t)) {
    return { action: 'set', mode: 'off', label: 'ambient sound off' };
  }
  if (/\b(?:play|start|turn\s+on|open|enable)\b.*\brain(?:\s+sound)?\b/i.test(t) || /^rain\s+sound$/i.test(t)) {
    return { action: 'set', mode: 'rain', label: 'gentle rain' };
  }
  if (/\b(?:play|start|turn\s+on|open|enable)\b.*\b(?:fireplace|campfire|hearth|fire)\b/i.test(t)) {
    return { action: 'set', mode: 'fire', label: 'warm fireplace' };
  }
  if (/\b(?:play|start|turn\s+on|open|enable)\b.*\b(?:white\s+noise|pink\s+noise|cafe|ambient)\b/i.test(t)) {
    return { action: 'set', mode: 'cafe', label: 'soft white noise' };
  }
  return null;
}

export function createAmbientSoundController() {
  let ctx = null;
  let masterGain = null;
  let noiseSource = null;
  let filterNode = null;
  let crackleTimer = null;
  let currentMode = 'off';
  let activeSound = 'off';
  let baseVolume = 0.22;
  let ducked = false;
  let muted = false;
  let weatherIsRaining = false;

  function ensureContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) ctx = new AudioCtx();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function createLoopedNoiseBuffer(audioCtx, flavor) {
    const sampleRate = audioCtx.sampleRate || 44100;
    const length = sampleRate * 4;
    const buffer = audioCtx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let lastBrown = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      if (flavor === 'fire') {
        lastBrown = (lastBrown + 0.03 * white) / 1.03;
        data[i] = lastBrown * 2.8;
      } else {
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.05) * (flavor === 'rain' ? 1.05 : 0.85);
      }
    }

    const fadeLen = Math.min(2048, Math.floor(length / 8));
    for (let i = 0; i < fadeLen; i++) {
      const t = i / fadeLen;
      const tailIdx = length - fadeLen + i;
      data[i] = data[i] * t + data[tailIdx] * (1 - t);
    }
    return buffer;
  }

  function targetGainValue() {
    if (muted || activeSound === 'off') return 0.0001;
    const clamped = Math.max(0.05, Math.min(0.65, Number(baseVolume) || 0.22));
    return ducked ? clamped * 0.14 : clamped;
  }

  function applyGainSmooth(sec = 0.25) {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
      masterGain.gain.linearRampToValueAtTime(targetGainValue(), now + sec);
    } catch {
      // Ignore
    }
  }

  function stopNodes() {
    if (crackleTimer) {
      clearInterval(crackleTimer);
      crackleTimer = null;
    }
    for (const node of [noiseSource, filterNode, masterGain]) {
      if (!node) continue;
      try {
        if (typeof node.stop === 'function') node.stop();
        node.disconnect();
      } catch {
        // Ignore
      }
    }
    noiseSource = null;
    filterNode = null;
    masterGain = null;
    activeSound = 'off';
  }

  function scheduleSubtleDetails(flavor) {
    if (crackleTimer) {
      clearInterval(crackleTimer);
      crackleTimer = null;
    }
    if (flavor !== 'rain' && flavor !== 'fire') return;
    crackleTimer = setInterval(() => {
      if (!ctx || !masterGain || muted || activeSound !== flavor || ctx.state !== 'running') return;
      if (Math.random() > (flavor === 'rain' ? 0.35 : 0.45)) return;
      try {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        if (flavor === 'rain') {
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1100 + Math.random() * 1400, now);
          osc.frequency.exponentialRampToValueAtTime(520, now + 0.045);
          g.gain.setValueAtTime(0.0001, now);
          g.gain.exponentialRampToValueAtTime(0.04, now + 0.006);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
          osc.connect(g);
          g.connect(masterGain);
          osc.start(now);
          osc.stop(now + 0.06);
        } else {
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(220 + Math.random() * 380, now);
          osc.frequency.exponentialRampToValueAtTime(70, now + 0.03);
          g.gain.setValueAtTime(0.0001, now);
          g.gain.exponentialRampToValueAtTime(0.08, now + 0.004);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);
          osc.connect(g);
          g.connect(masterGain);
          osc.start(now);
          osc.stop(now + 0.04);
        }
      } catch {
        // Ignore
      }
    }, 340);
  }

  function resolveTargetSound() {
    if (currentMode === 'auto_rain') return weatherIsRaining ? 'rain' : 'off';
    if (['rain', 'cafe', 'fire'].includes(currentMode)) return currentMode;
    return 'off';
  }

  function syncPlayback({ allowStartContext = false } = {}) {
    const desired = muted ? 'off' : resolveTargetSound();
    if (desired === 'off') {
      stopNodes();
      return;
    }
    if (desired === activeSound && noiseSource) {
      applyGainSmooth(0.28);
      return;
    }
    if (!allowStartContext && (!ctx || ctx.state !== 'running')) return;
    const audioCtx = ensureContext();
    if (!audioCtx) return;

    stopNodes();
    const buffer = createLoopedNoiseBuffer(audioCtx, desired);
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = audioCtx.createBiquadFilter();
    if (desired === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1050;
      filter.Q.value = 0.45;
    } else if (desired === 'fire') {
      filter.type = 'lowpass';
      filter.frequency.value = 460;
      filter.Q.value = 0.7;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 780;
      filter.Q.value = 0.5;
    }

    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(audioCtx.destination);
    src.start(0);

    noiseSource = src;
    filterNode = filter;
    masterGain = gain;
    activeSound = desired;
    applyGainSmooth(0.8);
    scheduleSubtleDetails(desired);
  }

  return {
    unlock: () => {
      if (currentMode !== 'off') {
        ensureContext();
        syncPlayback({ allowStartContext: true });
      }
    },
    configure: ({ mode = 'off', volume = 0.22 } = {}, { allowStartContext = false } = {}) => {
      currentMode = ['off', 'rain', 'cafe', 'fire', 'auto_rain'].includes(mode) ? mode : 'off';
      const v = Number(volume);
      baseVolume = Number.isFinite(v) ? Math.max(0.05, Math.min(0.65, v)) : 0.22;
      syncPlayback({ allowStartContext });
    },
    setWeatherRaining: (isRain) => {
      weatherIsRaining = Boolean(isRain);
      if (currentMode === 'auto_rain') syncPlayback({ allowStartContext: Boolean(ctx) });
    },
    setDucking: (isDucked) => {
      const next = Boolean(isDucked);
      if (ducked === next) return;
      ducked = next;
      applyGainSmooth(next ? 0.14 : 0.45);
    },
    setMuted: (nextMuted) => {
      muted = Boolean(nextMuted);
      if (muted) stopNodes();
      else syncPlayback({ allowStartContext: Boolean(ctx) });
    },
    getActiveSound: () => activeSound,
    getMode: () => currentMode,
  };
}
